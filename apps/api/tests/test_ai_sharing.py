"""Resposta da IA: salvar na biblioteca de uma matéria e publicar na Rede com o aviso de IA."""

from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, func, select

from estudos.core.db import SessionLocal
from estudos.modules.activity.models import ActivityDay
from estudos.modules.ai import sharing
from estudos.modules.ai.models import AiMessage
from estudos.modules.attempts.models import Attempt
from estudos.modules.materials.models import Material
from estudos.modules.social.models import Post
from estudos.modules.subjects.models import Subject
from tests.conftest import auth
from tests.test_follows import MINOR, make_user
from tests.test_posts_create import POST_OUT_KEYS, publish
from tests.test_posts_read import follow

ANSWER = (
    "A probabilidade condicional divide pelo evento dado.\n\nExemplo: P(A | B) = P(A e B)/P(B)."
)


# --- apoio ---------------------------------------------------------------------------------


async def _consented(client, name="ana", visibility="public", **kwargs) -> dict:
    who = await make_user(client, name, visibility, **kwargs)
    r = await client.put("/ai/consent", json={"accept": True}, headers=auth(who))
    assert r.status_code == 200, r.text
    return who


async def _answer(client, fake_llm, who, text=ANSWER) -> dict:
    """Uma troca com o Tutor; devolve a mensagem do assistente."""
    fake_llm.script.append(text)
    r = await client.post("/ai/conversations", json={}, headers=auth(who))
    assert r.status_code == 201, r.text
    r = await client.post(
        f"/ai/conversations/{r.json()['id']}/messages",
        json={"text": "Explique", "mode": "free"},
        headers=auth(who),
    )
    assert r.status_code == 201, r.text
    return r.json()["assistant_message"]


async def _own_subject(client, who, name="Minha matéria") -> str:
    r = await client.post("/subjects", json={"name": name}, headers=auth(who))
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _save(client, who, message_id, subject_id, **extra):
    return await client.post(
        f"/ai/messages/{message_id}/save-to-subject",
        json={"subject_id": subject_id, **extra},
        headers=auth(who),
    )


async def _materials(user_id: str) -> list[Material]:
    async with SessionLocal() as s:
        return list(await s.scalars(select(Material).where(Material.user_id == UUID(user_id))))


async def _count(model) -> int:
    async with SessionLocal() as s:
        return await s.scalar(select(func.count()).select_from(model))


# --- salvar na matéria ---------------------------------------------------------------------


async def test_save_assistant_message_creates_ai_note_in_subject(client, fake_llm):
    ana = await _consented(client)
    message = await _answer(client, fake_llm, ana)
    subject_id = await _own_subject(client, ana)

    r = await _save(client, ana, message["id"], subject_id)

    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["kind"], body["origin"], body["subject_id"]) == ("note", "ai", subject_id)
    assert (body["ai_generated"], body["source_label"]) == (True, "Gerado por IA")
    assert body["body"] == ANSWER and body["file_id"] is None and body["url"] is None
    assert body["title"] == "A probabilidade condicional divide pelo evento dado."
    [row] = await _materials(ana["id"])
    assert (row.kind, row.origin, row.ai_generated) == ("note", "ai", True)
    assert row.body == ANSWER and row.source_post_id is None and row.source_message_id is None
    assert str(row.source_ai_message_id) == message["id"]
    # Aparece na biblioteca como qualquer material, com o selo.
    r = await client.get(f"/materials?subject_id={subject_id}", headers=auth(ana))
    assert [m["id"] for m in r.json()] == [body["id"]] and r.json()[0]["ai_generated"] is True


async def test_title_is_optional_and_trimmed_when_given(client, fake_llm):
    ana = await _consented(client)
    message = await _answer(client, fake_llm, ana)
    subject_id = await _own_subject(client, ana)
    r = await _save(client, ana, message["id"], subject_id, title="  Meu resumo  ")
    assert r.status_code == 200 and r.json()["title"] == "Meu resumo"
    other = await _own_subject(client, ana, "Outra")
    for bad in ("", "   ", "x" * 201):
        assert (await _save(client, ana, message["id"], other, title=bad)).status_code == 422


async def test_save_twice_same_subject_is_409_other_subject_ok(client, fake_llm):
    ana = await _consented(client)
    message = await _answer(client, fake_llm, ana)
    first, second = await _own_subject(client, ana), await _own_subject(client, ana, "Outra")

    assert (await _save(client, ana, message["id"], first)).status_code == 200
    assert (await _save(client, ana, message["id"], first)).status_code == 409
    assert (await _save(client, ana, message["id"], second)).status_code == 200
    assert len(await _materials(ana["id"])) == 2


async def test_two_saves_at_once_create_one_material(client, fake_llm):
    import asyncio

    ana = await _consented(client)
    message = await _answer(client, fake_llm, ana)
    subject_id = await _own_subject(client, ana)

    results = await asyncio.gather(
        *(_save(client, ana, message["id"], subject_id) for _ in range(4))
    )

    assert sorted(r.status_code for r in results) == [200, 409, 409, 409]
    assert len(await _materials(ana["id"])) == 1


@pytest.mark.parametrize("gone", ["message", "subject"])
async def test_message_or_subject_deleted_while_saving_is_404(client, fake_llm, monkeypatch, gone):
    ana = await _consented(client)
    message = await _answer(client, fake_llm, ana)
    subject_id = await _own_subject(client, ana)
    check = sharing.get_visible_subject

    async def then_deleted(session, user, id_):
        """Some logo depois da conferência e antes da gravação."""
        found = await check(session, user, id_)
        row = (AiMessage, message["id"]) if gone == "message" else (Subject, subject_id)
        async with SessionLocal() as s:
            await s.execute(delete(row[0]).where(row[0].id == UUID(row[1])))
            await s.commit()
        return found

    with monkeypatch.context() as m:
        m.setattr(sharing, "get_visible_subject", then_deleted)
        r = await _save(client, ana, message["id"], subject_id)
    after = await _save(client, ana, message["id"], subject_id)
    assert (r.status_code, r.json()) == (404, after.json())
    assert after.status_code == 404 and await _count(Material) == 0


async def test_two_messages_with_identical_text_can_both_be_saved_in_one_subject(client, fake_llm):
    ana = await _consented(client)
    first = await _answer(client, fake_llm, ana, "Resposta idêntica")
    second = await _answer(client, fake_llm, ana, "Resposta idêntica")
    assert first["id"] != second["id"]
    subject_id = await _own_subject(client, ana)

    assert (await _save(client, ana, first["id"], subject_id)).status_code == 200
    assert (await _save(client, ana, second["id"], subject_id)).status_code == 200
    assert (await _save(client, ana, second["id"], subject_id)).status_code == 409
    assert len(await _materials(ana["id"])) == 2


async def test_editing_the_saved_note_does_not_allow_saving_the_same_message_again(
    client, fake_llm
):
    ana = await _consented(client)
    message = await _answer(client, fake_llm, ana)
    subject_id = await _own_subject(client, ana)
    assert (await _save(client, ana, message["id"], subject_id)).status_code == 200
    # Não há rota de edição de material: muda o corpo (e o título) por update direto.
    async with SessionLocal() as s:
        row = await s.scalar(select(Material).where(Material.user_id == UUID(ana["id"])))
        row.body, row.title = "Texto que o aluno reescreveu", "Meu título"
        await s.commit()

    assert (await _save(client, ana, message["id"], subject_id)).status_code == 409
    assert len(await _materials(ana["id"])) == 1


async def test_deleting_the_conversation_keeps_the_note_and_frees_the_link(client, fake_llm):
    ana = await _consented(client)
    message = await _answer(client, fake_llm, ana)
    subject_id = await _own_subject(client, ana)
    assert (await _save(client, ana, message["id"], subject_id)).status_code == 200
    async with SessionLocal() as s:
        conversation_id = (await s.get(AiMessage, UUID(message["id"]))).conversation_id
    r = await client.delete(f"/ai/conversations/{conversation_id}", headers=auth(ana))
    assert r.status_code == 204
    [row] = await _materials(ana["id"])
    assert row.source_ai_message_id is None and row.body == ANSWER


async def test_cannot_save_user_message_or_foreign_message(client, fake_llm):
    ana, bia = await _consented(client, "ana"), await _consented(client, "bia")
    message = await _answer(client, fake_llm, ana)
    subject_id = await _own_subject(client, ana)
    async with SessionLocal() as s:
        user_message = await s.scalar(
            select(AiMessage).where(AiMessage.user_id == UUID(ana["id"]), AiMessage.role == "user")
        )
    bia_subject = await _own_subject(client, bia)

    gone = await _save(client, ana, uuid4(), subject_id)
    assert gone.status_code == 404
    # Mensagem do usuário, mensagem de outra pessoa e id inexistente: o mesmo 404.
    for r in (
        await _save(client, ana, user_message.id, subject_id),
        await _save(client, bia, message["id"], bia_subject),
    ):
        assert (r.status_code, r.json()) == (404, gone.json())
    assert await _materials(ana["id"]) == [] and await _materials(bia["id"]) == []


async def test_subject_must_be_visible_and_enrolled_like_other_saves(client, fake_llm, catalog):
    ana, bia = await _consented(client, "ana"), await _consented(client, "bia")
    message = await _answer(client, fake_llm, ana)
    bia_subject = await _own_subject(client, bia)
    # Matéria de outra pessoa e matéria inexistente: 404, sem pistas e sem criar nada.
    assert (await _save(client, ana, message["id"], bia_subject)).status_code == 404
    assert (await _save(client, ana, message["id"], str(uuid4()))).status_code == 404
    assert await _materials(ana["id"]) == []
    # Matéria do catálogo vale, como nos outros "salvar" (sem exigir matrícula).
    assert (await _save(client, ana, message["id"], catalog["subject_id"])).status_code == 200


async def test_save_requires_consent(client, fake_llm):
    ana = await _consented(client)
    message = await _answer(client, fake_llm, ana)
    subject_id = await _own_subject(client, ana)
    assert (await client.delete("/ai/consent", headers=auth(ana))).status_code == 204
    r = await _save(client, ana, message["id"], subject_id)
    assert (r.status_code, r.json()["detail"]) == (403, {"code": "consent_required"})
    assert await _materials(ana["id"]) == []


async def test_ai_generated_material_never_counts_in_stats_or_activity(client, fake_llm):
    ana = await _consented(client)
    message = await _answer(client, fake_llm, ana)
    subject_id = await _own_subject(client, ana)
    before = (
        (await client.get("/learn/overview", headers=auth(ana))).json(),
        (await client.get("/activity/streak", headers=auth(ana))).json(),
        (await client.get(f"/learn/subjects/{subject_id}/overview", headers=auth(ana))).json(),
    )

    assert (await _save(client, ana, message["id"], subject_id)).status_code == 200

    after = (
        (await client.get("/learn/overview", headers=auth(ana))).json(),
        (await client.get("/activity/streak", headers=auth(ana))).json(),
        (await client.get(f"/learn/subjects/{subject_id}/overview", headers=auth(ana))).json(),
    )
    assert after == before
    assert await _count(ActivityDay) == 0 and await _count(Attempt) == 0


def test_client_cannot_create_ai_material_or_flag_through_the_manual_routes(client):
    from estudos.modules.materials.schemas import MaterialIn

    fields = MaterialIn.model_fields
    assert "ai_generated" not in fields and "origin" not in fields


async def test_manual_material_and_flashcard_ignore_a_forged_ai_flag(client):
    ana = await make_user(client, "ana", "public")
    subject_id = await _own_subject(client, ana)
    r = await client.post(
        "/materials",
        json={
            "subject_id": subject_id,
            "kind": "note",
            "title": "Meu",
            "body": "texto",
            "ai_generated": True,
            "origin": "ai",
        },
        headers=auth(ana),
    )
    assert r.status_code == 201
    assert (r.json()["ai_generated"], r.json()["origin"]) == (False, "own")
    r = await client.post(
        "/flashcards",
        json={"subject_id": subject_id, "front": "a", "back": "b", "ai_generated": True},
        headers=auth(ana),
    )
    assert r.status_code == 201 and r.json()["ai_generated"] is False


# --- publicar na Rede ----------------------------------------------------------------------


async def _post_row(post_id: str) -> Post:
    async with SessionLocal() as s:
        return await s.get(Post, UUID(post_id))


async def test_post_with_ai_message_id_marks_post_ai_generated(client, fake_llm):
    ana = await _consented(client)
    message = await _answer(client, fake_llm, ana)

    r = await publish(client, ana, body=ANSWER, ai_message_id=message["id"])

    assert r.status_code == 201, r.text
    assert r.json()["ai_generated"] is True and set(r.json()) == POST_OUT_KEYS
    assert (await _post_row(r.json()["id"])).ai_generated is True
    # Sem o vínculo, o post é comum.
    plain = await publish(client, ana)
    assert plain.json()["ai_generated"] is False


async def test_ai_message_id_of_another_author_is_404_and_post_not_created(client, fake_llm):
    ana, bia = await _consented(client, "ana"), await _consented(client, "bia", "public")
    message = await _answer(client, fake_llm, ana)
    before = await _count(Post)

    foreign = await publish(client, bia, ai_message_id=message["id"])
    missing = await publish(client, bia, ai_message_id=str(uuid4()))

    assert foreign.status_code == 404 and (foreign.status_code, foreign.json()) == (
        missing.status_code,
        missing.json(),
    )
    assert await _count(Post) == before


async def test_user_message_id_is_404_too(client, fake_llm):
    ana = await _consented(client)
    await _answer(client, fake_llm, ana)
    async with SessionLocal() as s:
        user_message = await s.scalar(select(AiMessage).where(AiMessage.role == "user"))
    r = await publish(client, ana, ai_message_id=str(user_message.id))
    assert r.status_code == 404 and await _count(Post) == 0


async def test_post_body_may_be_edited_and_flag_stays(client, fake_llm):
    ana = await _consented(client)
    message = await _answer(client, fake_llm, ana)
    r = await publish(
        client, ana, body="Meu texto, bem diferente da resposta", ai_message_id=message["id"]
    )
    assert r.status_code == 201, r.text
    post_id = r.json()["id"]
    row = await _post_row(post_id)
    assert row.body == "Meu texto, bem diferente da resposta" and row.ai_generated is True
    # Não há rota de edição do post: a leitura confirma que o selo acompanha o texto.
    r = await client.get(f"/posts/{post_id}", headers=auth(ana))
    assert r.json()["ai_generated"] is True and r.json()["body"] == row.body


async def test_flag_cannot_be_set_without_a_valid_ai_message_id(client):
    ana = await make_user(client, "ana", "public")

    r = await publish(client, ana, ai_generated=True)

    assert r.status_code == 201, r.text
    assert r.json()["ai_generated"] is False
    assert (await _post_row(r.json()["id"])).ai_generated is False
    # Com um ai_message_id inválido o selo também não nasce da flag do corpo.
    r = await publish(client, ana, ai_generated=True, ai_message_id=str(uuid4()))
    assert r.status_code == 404 and await _count(Post) == 1


async def test_restricted_minor_cannot_publish_even_with_own_message(client, fake_llm):
    kid = await _consented(client, "kid", "private", birth_date=MINOR)
    message = await _answer(client, fake_llm, kid)
    r = await publish(client, kid, ai_message_id=message["id"])
    assert r.status_code == 403 and await _count(Post) == 0


async def test_feed_and_post_detail_expose_ai_generated(client, fake_llm):
    ana, bia = await _consented(client, "ana"), await make_user(client, "bia")
    message = await _answer(client, fake_llm, ana)
    ai = (await publish(client, ana, body="com IA", ai_message_id=message["id"])).json()["id"]
    plain = (await publish(client, ana, body="sem IA")).json()["id"]

    r = await client.get(f"/posts/{ai}", headers=auth(bia))
    assert r.status_code == 200 and r.json()["ai_generated"] is True
    r = await client.get(f"/posts/{plain}", headers=auth(bia))
    assert r.json()["ai_generated"] is False

    await follow(client, bia, "ana")
    expected = {ai: True, plain: False}
    for tab in ("following", "for_you"):
        r = await client.get("/feed", params={"tab": tab}, headers=auth(bia))
        assert r.status_code == 200, r.text
        assert {p["id"]: p["ai_generated"] for p in r.json()["items"]} == expected
    r = await client.get("/profiles/ana/posts", headers=auth(bia))
    assert {p["id"]: p["ai_generated"] for p in r.json()["items"]} == expected
    r = await client.get("/search", params={"q": "com IA", "type": "posts"}, headers=auth(bia))
    assert r.status_code == 200, r.text
    assert {p["id"]: p["ai_generated"] for p in r.json()["posts"]}[ai] is True

    # Também na lista de salvos.
    assert (await client.put(f"/posts/{ai}/saved", headers=auth(bia))).status_code == 204
    r = await client.get("/saved-posts", headers=auth(bia))
    assert [p["ai_generated"] for p in r.json()["items"]] == [True]


async def test_post_audience_rules_unchanged(client, fake_llm):
    """Post só para seguidores segue invisível a quem não segue, com ou sem o selo de IA."""
    ana, bia = await _consented(client, "ana"), await make_user(client, "bia")
    message = await _answer(client, fake_llm, ana)
    r = await publish(client, ana, visibility="followers", ai_message_id=message["id"])
    assert r.status_code == 201, r.text
    post_id = r.json()["id"]

    assert (await client.get(f"/posts/{post_id}", headers=auth(bia))).status_code == 404
    feed = await client.get("/feed", params={"tab": "for_you"}, headers=auth(bia))
    assert feed.json()["items"] == []
    assert (await client.get(f"/posts/{post_id}", headers=auth(ana))).status_code == 200
    # Perfil só para seguidores continua exigindo post só para seguidores.
    private = await _consented(client, "caio", "followers")
    msg = await _answer(client, fake_llm, private)
    r = await publish(client, private, visibility="public", ai_message_id=msg["id"])
    assert r.status_code == 422


@pytest.mark.parametrize("field", ["ai_generated"])
def test_post_in_does_not_expose_the_flag_as_input(field):
    from estudos.modules.social.schemas import PostIn

    assert field not in PostIn.model_fields and "ai_message_id" in PostIn.model_fields
