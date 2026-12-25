"""Salvar mensagem de canal na biblioteca de uma materia (copia, privada a quem salva)."""

import asyncio
from uuid import UUID, uuid4

import pytest
from sqlalchemy import event, func, select, update

from estudos.core.db import SessionLocal, engine
from estudos.core.imagemeta import strip_image_metadata
from estudos.core.storage import get_storage
from estudos.modules.communities.library import build_source_label
from estudos.modules.communities.models import Message
from estudos.modules.files.models import File
from estudos.modules.files.service import in_use
from estudos.modules.materials.models import Material
from estudos.modules.questions.models import Question
from estudos.modules.subjects.models import Subject
from estudos.modules.users.models import User
from tests.conftest import auth
from tests.imagens import GPS, make_jpeg, make_jpeg_with_metadata, make_png
from tests.queries import count_queries
from tests.test_channels import new_channel
from tests.test_communities import (
    WHEN,
    created,
    set_member,
    slow_commit,  # noqa: F401  (fixture)
)
from tests.test_community_members import ban, become_minor, remove, users
from tests.test_files import PDF
from tests.test_follows import MINOR, make_user
from tests.test_messages import (
    MESSAGE_NOT_FOUND,
    block,
    change_message,
    erase,
    link,
    pdf,
    room,
    sent,
)
from tests.test_posts_create import publish, upload
from tests.test_save_to_subject import (
    assert_no_orphans,
    file_bytes,
    files_of,
    keys_on_disk,
    materials_of,
    overwrite_bytes,
    own_subject,
)

ALREADY_SAVED = {"detail": "Esta mensagem ja esta nesta materia"}
SUBJECT_NOT_FOUND = {"detail": "Disciplina nao encontrada"}
OUT_FIELDS = {
    "id", "subject_id", "kind", "title", "body", "url", "file_id", "origin", "source_label",
    "ai_generated",
    "created_at",
}  # fmt: skip


async def save(client, who, mid, sid):
    return await client.post(
        f"/messages/{mid}/save-to-subject", json={"subject_id": str(sid)}, headers=auth(who)
    )


async def saved(client, who, mid, sid) -> list[dict]:
    r = await save(client, who, mid, sid)
    assert r.status_code == 200, r.text
    return r.json()


async def library(client, who) -> list[dict]:
    r = await client.get("/materials", headers=auth(who))
    assert r.status_code == 200, r.text
    return r.json()


async def assert_nothing_saved(who) -> None:
    assert await materials_of(who["id"]) == [] and await files_of(who["id"]) == []
    assert keys_on_disk(who["id"]) == set()


# --- texto e questao --------------------------------------------------------------------------


async def test_text_message_becomes_a_note(client):
    _, chid, ana, _, bia, _ = await room(client)
    sid = await own_subject(client, bia)
    text = "Lei de <b>Bayes</b> <script>x</script>"
    m = await sent(client, ana, chid, text)
    r = await save(client, bia, m["id"], sid)
    assert r.status_code == 200, r.text
    [note] = r.json()
    assert set(note) == OUT_FIELDS
    assert note["kind"] == "note" and note["subject_id"] == sid and note["body"] == text
    assert note["title"] == "Material de @ana"
    assert note["origin"] == "message" and note["source_label"] == "@ana · #Geral"
    assert note["file_id"] is None and note["url"] is None
    assert "example.com" not in r.text and ana["id"] not in r.text
    [row] = await materials_of(bia["id"])
    assert row.source_message_id == UUID(m["id"]) and row.source_position == 0
    assert row.source_post_id is None
    # A biblioteca mostra a origem, como ja faz com post.
    assert await library(client, bia) == [note]


async def test_question_goes_without_the_answer(client, catalog):
    _, chid, ana, _, bia, _ = await room(client)
    sid = await own_subject(client, bia)
    qid = catalog["question_ids"][0]
    async with SessionLocal() as s:
        await s.execute(
            update(Question)
            .where(Question.id == UUID(qid))
            .values(
                choices=["errada um", "SEGREDO-certa", "errada dois"],
                correct_answer="SEGREDO-certa",
                short_solution="SEGREDO-curta",
                step_solution="SEGREDO-passos",
            )
        )
        await s.commit()
    only = await sent(client, ana, chid, question_id=qid)
    both = await sent(client, ana, chid, "Quem consegue?", question_id=qid)

    statements: list[str] = []

    def on_execute(conn, cursor, statement, *args):
        statements.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", on_execute)
    try:
        first = await save(client, bia, only["id"], sid)
        second = await save(client, bia, both["id"], sid)
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", on_execute)
    assert first.json()[0]["body"] == "Questao: Questao 0"
    assert second.json()[0]["body"] == "Quem consegue?\n\nQuestao: Questao 0"
    for r in (first, second):
        assert "SEGREDO" not in r.text and "errada" not in r.text and "correct" not in r.text
    # O gabarito nem sai do banco.
    sql = "\n".join(statements)
    assert "questions.statement" in sql
    for column in ("correct_answer", "short_solution", "step_solution", "choices"):
        assert column not in sql


async def test_message_that_lost_its_only_content_is_404(client, catalog):
    """A questao saiu do catalogo depois do envio: nada restou para copiar."""
    _, chid, ana, _, bia, _ = await room(client)
    sid = await own_subject(client, bia)
    m = await sent(client, ana, chid, question_id=catalog["question_ids"][0])
    async with SessionLocal() as s:
        subject = UUID(catalog["subject_id"])
        await s.execute(
            update(Subject).where(Subject.id == subject).values(owner_id=UUID(ana["id"]))
        )
        await s.commit()
    r = await save(client, bia, m["id"], sid)
    assert r.status_code == 404 and r.json() == MESSAGE_NOT_FOUND
    await assert_nothing_saved(bia)


async def test_author_without_username_is_a_student(client):
    _, chid, ana, _, bia, _ = await room(client, visibility="private")
    sid = await own_subject(client, bia)
    m = await sent(client, ana, chid, "oi")
    async with SessionLocal() as s:
        await s.execute(update(User).where(User.id == UUID(ana["id"])).values(username=None))
        await s.commit()
    [note] = await saved(client, bia, m["id"], sid)
    assert note["source_label"] == "@estudante · #Geral"
    assert note["title"] == "Material de um estudante"


def test_source_label_is_cut_at_one_hundred():
    assert build_source_label("ana", "Geral") == "@ana · #Geral"
    label = build_source_label("u" * 60, "c" * 60)
    assert len(label) == 100 and label.startswith("@" + "u" * 60 + " · #c")


# --- anexos -----------------------------------------------------------------------------------


async def test_pdf_becomes_a_material_with_a_new_file(client):
    _, chid, ana, _, bia, _ = await room(client)
    sid = await own_subject(client, bia)
    original = await pdf(client, ana)
    m = await sent(client, ana, chid, attachment_file_ids=[original])
    [material] = await saved(client, bia, m["id"], sid)
    assert material["kind"] == "pdf" and material["body"] is None
    assert material["file_id"] != original
    [copy] = await files_of(bia["id"])
    assert str(copy.id) == material["file_id"] and copy.owner_id == UUID(bia["id"])
    assert copy.storage_key.startswith(f"{bia['id']}/")
    assert await file_bytes(material["file_id"]) == await file_bytes(original) == PDF
    # Conta como "em uso": nao gasta a cota de arquivos enviados e nao usados.
    async with SessionLocal() as s:
        unused = await s.scalar(
            select(func.count()).where(File.owner_id == UUID(bia["id"]), ~in_use())
        )
    assert unused == 0
    await assert_no_orphans(bia["id"])
    # A copia e so de quem salvou: nem o autor da mensagem a alcanca.
    assert (await link(client, ana, material["file_id"])).status_code == 404
    assert await library(client, ana) == []


async def test_each_attachment_is_a_material_in_order_with_the_text(client):
    _, chid, ana, _, bia, _ = await room(client)
    sid = await own_subject(client, bia)
    files = [await pdf(client, ana), await upload(client, ana), await pdf(client, ana)]
    m = await sent(client, ana, chid, "Lista 3", attachment_file_ids=files)
    out = await saved(client, bia, m["id"], sid)
    assert [x["kind"] for x in out] == ["pdf", "image", "pdf"]
    assert {x["body"] for x in out} == {"Lista 3"}
    assert {x["source_label"] for x in out} == {"@ana · #Geral"}
    rows = await materials_of(bia["id"])
    assert [r.source_position for r in rows] == [0, 1, 2]
    assert [str(r.id) for r in rows] == [x["id"] for x in out]
    assert len({x["file_id"] for x in out} - set(files)) == 3
    await assert_no_orphans(bia["id"])


async def test_copy_survives_deleting_the_message_and_the_original(client):
    _, chid, ana, _, bia, _ = await room(client)
    sid = await own_subject(client, bia)
    original = await pdf(client, ana)
    m = await sent(client, ana, chid, "aula", attachment_file_ids=[original])
    [material] = await saved(client, bia, m["id"], sid)
    assert (await erase(client, ana, m["id"])).status_code == 204
    assert await library(client, bia) == [material]
    # Some de vez do banco (como quando a conta do autor e apagada) e do storage.
    async with SessionLocal() as s:
        record = await s.get(File, UUID(original))
        await get_storage().delete(record.storage_key)
        await s.delete(await s.get(Message, UUID(m["id"])))
        await s.flush()
        await s.delete(record)
        await s.commit()
    assert await library(client, bia) == [material]
    [row] = await materials_of(bia["id"])
    assert row.source_message_id is None
    content = await client.get((await link(client, bia, material["file_id"])).json()["path"])
    assert content.status_code == 200 and content.content == PDF


async def test_deleting_the_copy_keeps_the_original_and_allows_saving_again(client):
    _, chid, ana, _, bia, _ = await room(client)
    sid = await own_subject(client, bia)
    original = await pdf(client, ana)
    m = await sent(client, ana, chid, attachment_file_ids=[original])
    [material] = await saved(client, bia, m["id"], sid)
    r = await client.delete(f"/materials/{material['id']}", headers=auth(bia))
    assert r.status_code == 204
    assert await file_bytes(original) == PDF
    await assert_nothing_saved(bia)
    await saved(client, bia, m["id"], sid)


async def test_old_image_with_gps_is_cleaned_in_the_copy(client):
    _, chid, ana, _, bia, _ = await room(client)
    sid = await own_subject(client, bia)
    original = await upload(client, ana, make_jpeg(), "a.jpg", "image/jpeg")
    m = await sent(client, ana, chid, attachment_file_ids=[original])
    dirty = make_jpeg_with_metadata()
    await overwrite_bytes(original, dirty)
    assert GPS in await file_bytes(original)
    [material] = await saved(client, bia, m["id"], sid)
    copied = await file_bytes(material["file_id"])
    assert GPS not in copied and copied == strip_image_metadata(dirty, "image/jpeg")
    [copy] = await files_of(bia["id"])
    assert copy.size_bytes == len(copied)


# --- tudo ou nada -----------------------------------------------------------------------------


@pytest.mark.parametrize("failing", [1, 2, 3])
async def test_storage_failure_undoes_everything(client, monkeypatch, failing):
    _, chid, ana, _, bia, _ = await room(client)
    sid = await own_subject(client, bia)
    files = [await pdf(client, ana) for _ in range(3)]
    m = await sent(client, ana, chid, "x", attachment_file_ids=files)
    storage_type = type(get_storage())
    original_put = storage_type.put
    calls = []

    async def flaky_put(self, key, data):
        calls.append(key)
        if len(calls) == failing:
            await original_put(self, key, data[:3])  # grava pela metade e falha
            raise OSError("disco cheio")
        await original_put(self, key, data)

    monkeypatch.setattr(storage_type, "put", flaky_put)
    r = await save(client, bia, m["id"], sid)
    assert r.status_code == 503 and "disco" not in r.text
    assert len(calls) == failing
    await assert_nothing_saved(bia)
    monkeypatch.setattr(storage_type, "put", original_put)
    assert len(await saved(client, bia, m["id"], sid)) == 3  # nada ficou bloqueando


async def test_missing_original_and_corrupt_image_undo_everything(client):
    _, chid, ana, _, bia, _ = await room(client)
    sid = await own_subject(client, bia)
    gone, broken = await pdf(client, ana), await upload(client, ana)
    lost = await sent(client, ana, chid, attachment_file_ids=[await pdf(client, ana), gone])
    corrupt = await sent(client, ana, chid, attachment_file_ids=[await pdf(client, ana), broken])
    async with SessionLocal() as s:
        await get_storage().delete((await s.get(File, UUID(gone))).storage_key)
    await overwrite_bytes(broken, make_png()[:20])
    r = await save(client, bia, lost["id"], sid)
    assert r.status_code == 409
    assert r.json()["detail"] == "Um dos anexos da mensagem nao esta mais disponivel"
    r = await save(client, bia, corrupt["id"], sid)
    assert r.status_code == 422 and r.json()["detail"] == "Imagem invalida"
    await assert_nothing_saved(bia)


async def test_insert_conflict_after_copy_removes_the_copied_bytes(client, monkeypatch):
    """Outra requisicao grava a segunda posicao enquanto esta copia os bytes."""
    _, chid, ana, _, bia, _ = await room(client)
    sid = await own_subject(client, bia)
    files = [await pdf(client, ana), await pdf(client, ana)]
    m = await sent(client, ana, chid, attachment_file_ids=files)
    storage_type = type(get_storage())
    original_put = storage_type.put
    calls = []

    async def racing_put(self, key, data):
        await original_put(self, key, data)
        calls.append(key)
        if len(calls) < 2:
            return
        async with SessionLocal() as s:
            s.add(
                Material(
                    user_id=UUID(bia["id"]),
                    subject_id=UUID(sid),
                    kind="note",
                    title="da outra requisicao",
                    origin="message",
                    source_message_id=UUID(m["id"]),
                    source_position=1,
                )
            )
            await s.commit()

    monkeypatch.setattr(storage_type, "put", racing_put)
    r = await save(client, bia, m["id"], sid)
    assert r.status_code == 409 and r.json() == ALREADY_SAVED
    [only] = await materials_of(bia["id"])
    assert only.title == "da outra requisicao"
    assert await files_of(bia["id"]) == [] and keys_on_disk(bia["id"]) == set()


async def test_concurrent_saves_create_once_without_orphans(
    client,
    monkeypatch,
    slow_commit,  # noqa: F811
):
    _, chid, ana, _, bia, _ = await room(client)
    sid = await own_subject(client, bia)
    files = [await pdf(client, ana), await upload(client, ana)]
    m = await sent(client, ana, chid, attachment_file_ids=files)
    storage_type = type(get_storage())
    original_put = storage_type.put
    written = []

    async def spy_put(self, key, data):
        written.append(key)
        await original_put(self, key, data)

    monkeypatch.setattr(storage_type, "put", spy_put)
    results = await asyncio.gather(*[save(client, bia, m["id"], sid) for _ in range(2)])
    assert sorted(r.status_code for r in results) == [200, 409], [r.text for r in results]
    assert next(r for r in results if r.status_code == 409).json() == ALREADY_SAVED
    assert len(written) == 4  # as duas passaram da pre-checagem: a corrida aconteceu mesmo
    assert len(await materials_of(bia["id"])) == len(await files_of(bia["id"])) == 2
    await assert_no_orphans(bia["id"])


# --- repeticao --------------------------------------------------------------------------------


async def test_same_subject_is_409_other_subject_and_other_person_are_ok(client):
    _, chid, ana, _, bia, caio = await room(client)
    first, second = await own_subject(client, bia, "A"), await own_subject(client, bia, "B")
    m = await sent(client, ana, chid, attachment_file_ids=[await pdf(client, ana)])
    await saved(client, bia, m["id"], first)
    again = await save(client, bia, m["id"], first)
    assert again.status_code == 409 and again.json() == ALREADY_SAVED
    assert len(await files_of(bia["id"])) == 1  # o 409 nao copiou nada
    await saved(client, bia, m["id"], second)
    await saved(client, caio, m["id"], await own_subject(client, caio))
    await saved(client, ana, m["id"], await own_subject(client, ana))  # a propria mensagem
    await assert_no_orphans(bia["id"])


# --- quem pode --------------------------------------------------------------------------------


async def test_subject_of_another_user_is_404_like_a_missing_one(client, catalog):
    _, chid, ana, _, bia, _ = await room(client)
    m = await sent(client, ana, chid, "oi")
    for sid in (await own_subject(client, ana), uuid4()):
        r = await save(client, bia, m["id"], sid)
        assert r.status_code == 404 and r.json() == SUBJECT_NOT_FOUND
    await assert_nothing_saved(bia)
    await saved(client, bia, m["id"], catalog["subject_id"])


async def test_unreadable_message_hides_even_the_subject_error(client):
    """Mensagem primeiro: com a materia alheia, invalida ou propria, a resposta e a mesma."""
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana, visibility="private")
    chid = await new_channel(client, ana, c["id"])
    m = await sent(client, ana, chid, "segredo")
    for sid in (await own_subject(client, bia), await own_subject(client, ana), uuid4()):
        for mid in (m["id"], uuid4()):
            r = await save(client, bia, mid, sid)
            assert r.status_code == 404 and r.json() == MESSAGE_NOT_FOUND
    await assert_nothing_saved(bia)


@pytest.mark.parametrize(
    "cause",
    ["deleted", "hidden", "banned", "removed", "blocks_author", "blocked_by_author", "minor"],
)
async def test_losing_access_blocks_new_copies_but_keeps_the_old_one(client, cause):
    """A permissao vale no momento de salvar: a copia ja feita fica."""
    visibility = "public" if cause == "minor" else "private"
    cid, chid, ana, _, bia, caio = await room(client, visibility=visibility)
    first, second = await own_subject(client, bia, "A"), await own_subject(client, bia, "B")
    m = await sent(client, caio, chid, "resumo", attachment_file_ids=[await pdf(client, caio)])
    [material] = await saved(client, bia, m["id"], first)
    if cause == "deleted":
        assert (await erase(client, caio, m["id"])).status_code == 204
    elif cause == "hidden":
        await change_message(m["id"], hidden_at=WHEN)
    elif cause == "banned":
        assert (await ban(client, ana, cid, bia)).status_code == 200
    elif cause == "removed":
        assert (await remove(client, ana, cid, bia)).status_code < 300
    elif cause == "blocks_author":
        await block(bia, caio)
    elif cause == "blocked_by_author":
        await block(caio, bia)
    else:
        await become_minor(client, caio)
    for sid in (first, second):  # nem o 409 denuncia que a mensagem ainda existe
        r = await save(client, bia, m["id"], sid)
        assert r.status_code == 404 and r.json() == MESSAGE_NOT_FOUND
    assert await library(client, bia) == [material]
    content = await client.get((await link(client, bia, material["file_id"])).json()["path"])
    assert content.status_code == 200 and content.content == PDF


async def test_restricted_minor_saves_from_private_but_not_public(client):
    ana = await make_user(client, "ana")
    kid = await make_user(client, None, birth_date=MINOR)
    sid = await own_subject(client, kid)
    for visibility, expected in (("private", 200), ("public", 404)):
        c = await created(client, ana, visibility=visibility)
        await set_member(c["id"], kid)
        chid = await new_channel(client, ana, c["id"])
        m = await sent(client, ana, chid, "oi", attachment_file_ids=[await upload(client, ana)])
        r = await save(client, kid, m["id"], sid)
        assert r.status_code == expected, r.text
    assert r.json() == MESSAGE_NOT_FOUND


async def test_visitor_of_a_public_community_can_save(client):
    """Salvar e copiar o que se le: nao exige ser membro, diferente de reagir."""
    _, chid, ana, _, _, _ = await room(client)
    visitor = await make_user(client, "visita")
    m = await sent(client, ana, chid, "oi")
    await saved(client, visitor, m["id"], await own_subject(client, visitor))


async def test_author_saves_own_hidden_message(client):
    _, chid, _, _, bia, _ = await room(client)
    m = await sent(client, bia, chid, "oi")
    await change_message(m["id"], hidden_at=WHEN)
    await saved(client, bia, m["id"], await own_subject(client, bia))


async def test_body_accepts_only_the_subject(client):
    _, chid, ana, _, bia, _ = await room(client)
    m = await sent(client, ana, chid, "oi")
    sid = await own_subject(client, bia)
    url = f"/messages/{m['id']}/save-to-subject"
    for body in ({}, {"subject_id": "x"}, {"subject_id": sid, "source_label": "@x"}):
        r = await client.post(url, json=body, headers=auth(bia))
        assert r.status_code == 422, r.text
    assert (await client.post(url, json={"subject_id": sid})).status_code == 401
    await assert_nothing_saved(bia)


async def test_client_cannot_forge_a_message_origin(client, catalog):
    _, chid, ana, _, bia, _ = await room(client)
    m = await sent(client, ana, chid, "oi")
    r = await client.post(
        "/materials",
        json={
            "subject_id": catalog["subject_id"],
            "kind": "note",
            "title": "t",
            "body": "x",
            "origin": "message",
            "source_label": "@ana · #Geral",
            "source_message_id": m["id"],
            "source_position": 0,
        },
        headers=auth(bia),
    )
    assert r.status_code == 201 and r.json()["origin"] == "own"
    assert r.json()["source_label"] is None
    [row] = await materials_of(bia["id"])
    assert row.source_message_id is None


# --- limites ----------------------------------------------------------------------------------


async def test_rate_limit_is_shared_with_saving_posts(client):
    _, chid, ana, _, bia, _ = await room(client)
    sid = await own_subject(client, bia)
    m = await sent(client, ana, chid, "oi")
    r = await publish(client, await make_user(client, "autora", "public"))
    assert r.status_code == 201, r.text
    post = f"/posts/{r.json()['id']}"
    for _ in range(27):
        assert (await client.put(f"{post}/saved", headers=auth(bia))).status_code == 204
    codes = [(await save(client, bia, m["id"], sid)).status_code for _ in range(3)]
    assert codes == [200, 409, 409]
    blocked = await save(client, bia, m["id"], sid)
    assert blocked.status_code == 429 and "Retry-After" in blocked.headers
    assert (await client.put(f"{post}/saved", headers=auth(bia))).status_code == 429
    r = await client.post(f"{post}/save-to-subject", json={"subject_id": sid}, headers=auth(bia))
    assert r.status_code == 429


async def test_query_count_does_not_grow_with_attachments(client, catalog):
    _, chid, ana, _, bia, _ = await room(client)
    sid = await own_subject(client, bia)
    qid, counts = catalog["question_ids"][0], []
    for n in (1, 4):
        files = [await pdf(client, ana) for _ in range(n)]
        m = await sent(client, ana, chid, "x", attachment_file_ids=files, question_id=qid)
        count, r = await count_queries(save(client, bia, m["id"], sid))
        assert r.status_code == 200 and len(r.json()) == n
        counts.append(count)
    assert counts[0] == counts[1] <= 10, counts
