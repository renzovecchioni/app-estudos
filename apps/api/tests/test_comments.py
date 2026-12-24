"""Comentarios, respostas e solucao aceita (Fase 4, Task 10)."""

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import func, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.db import SessionLocal
from estudos.modules.moderation.models import Report
from estudos.modules.profiles.models import Block
from estudos.modules.social.comments import get_visible_comment
from estudos.modules.social.models import Comment
from estudos.modules.users.models import User
from tests.comment_routes import COMMENT_ROUTES, route_id
from tests.conftest import auth
from tests.queries import count_queries
from tests.test_follows import ADULT, MINOR, make_user
from tests.test_posts_create import publish, upload
from tests.test_posts_read import follow, get_post, set_post

START = datetime(2026, 12, 20, 12, tzinfo=UTC)
COMMENT_KEYS = {"id", "post_id", "parent_id", "author", "body", "mark", "status", "created_at"}
THREAD_KEYS = COMMENT_KEYS | {"replies"}
AUTHOR_KEYS = {"id", "username", "display_name", "avatar_file_id"}
NOT_FOUND = {"detail": "Comentario nao encontrado"}
INVALID_PARENT = "Comentario pai invalido"


# --- ajudas ---------------------------------------------------------------------------------


async def comment(client, who, post_id, body="Boa pergunta", parent_id=None):
    payload = {"body": body}
    if parent_id is not None:
        payload["parent_id"] = parent_id
    return await client.post(f"/posts/{post_id}/comments", json=payload, headers=auth(who))


async def new_comment(client, who, post_id, body="Boa pergunta", parent_id=None) -> dict:
    r = await comment(client, who, post_id, body, parent_id)
    assert r.status_code == 201, r.text
    return r.json()


async def thread(client, who, post_id, cursor=None):
    params = {"cursor": cursor} if cursor else {}
    return await client.get(f"/posts/{post_id}/comments", params=params, headers=auth(who))


async def items(client, who, post_id) -> list[dict]:
    r = await thread(client, who, post_id)
    assert r.status_code == 200, r.text
    return r.json()["items"]


async def delete(client, who, comment_id):
    return await client.delete(f"/comments/{comment_id}", headers=auth(who))


async def mark(client, who, comment_id, value):
    return await client.put(f"/comments/{comment_id}/mark", json={"mark": value}, headers=auth(who))


async def post_of(client, author, kind="text", **fields) -> str:
    r = await publish(client, author, kind=kind, **fields)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def block(client, blocker, blocked):
    r = await client.put(f"/blocks/{blocked['id']}", headers=auth(blocker))
    assert r.status_code == 204, r.text


async def comment_count(client, who, post_id) -> int:
    return (await get_post(client, who, post_id)).json()["comment_count"]


async def set_birth_date(client, who, birth_date) -> None:
    """Pela rota real: `PATCH /me` tambem torna o perfil privado e desfaz os seguimentos."""
    r = await client.patch("/me", json={"birth_date": birth_date}, headers=auth(who))
    assert r.status_code == 200 and r.json()["is_restricted_minor"] is True, r.text


async def set_comment(comment_id: str, **values) -> None:
    async with SessionLocal() as s:
        await s.execute(update(Comment).where(Comment.id == UUID(comment_id)).values(**values))
        await s.commit()


async def row(comment_id: str) -> Comment:
    async with SessionLocal() as s:
        return await s.get(Comment, UUID(comment_id))


async def rows_of_post(post_id: str) -> list[Comment]:
    async with SessionLocal() as s:
        return list(await s.scalars(select(Comment).where(Comment.post_id == UUID(post_id))))


async def seed(
    post_id: str, author_id: str, n: int, *, parent_id=None, start=START, prefix="c"
) -> list[str]:
    """`n` comentarios inseridos direto, um minuto de distancia entre eles."""
    rows = [
        {
            "id": uuid4(),
            "post_id": UUID(post_id),
            "author_id": UUID(author_id),
            "parent_id": UUID(parent_id) if parent_id else None,
            "body": f"{prefix}{i}",
            "created_at": start + timedelta(minutes=i),
        }
        for i in range(n)
    ]
    async with SessionLocal() as s:
        await s.execute(insert(Comment), rows)
        await s.commit()
    return [str(r["id"]) for r in rows]


@pytest.fixture
def slow_commit(monkeypatch):
    """Alarga a janela entre gravar e confirmar: sem o travamento do post, as marcas colidem."""
    original = AsyncSession.commit

    async def commit(self):
        await asyncio.sleep(0.15)
        await original(self)

    monkeypatch.setattr(AsyncSession, "commit", commit)


async def trio(client):
    """Ana (autora, perfil publico), Bia e Carol (comentaristas, adultas com username)."""
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    carol = await make_user(client, "carol")
    return ana, bia, carol


# --- comentar -------------------------------------------------------------------------------


async def test_comment_is_created_with_the_full_shape(client):
    ana, bia, _ = await trio(client)
    post_id = await post_of(client, ana)
    r = await comment(client, bia, post_id, "  Por que o denominador muda?  ")
    assert r.status_code == 201
    body = r.json()
    assert set(body) == COMMENT_KEYS
    assert body["body"] == "Por que o denominador muda?"  # sem os espacos das pontas
    assert body["post_id"] == post_id and body["parent_id"] is None
    assert body["mark"] is None and body["status"] == "visible"
    assert set(body["author"]) == AUTHOR_KEYS
    assert body["author"]["id"] == bia["id"] and body["author"]["username"] == "bia"
    stored = await row(body["id"])
    assert str(stored.author_id) == bia["id"] and stored.deleted_at is None


async def test_reply_and_reply_to_reply_attach_to_the_top_comment(client):
    ana, bia, carol = await trio(client)
    post_id = await post_of(client, ana)
    top = await new_comment(client, bia, post_id, "topo")
    reply = await new_comment(client, carol, post_id, "resposta", parent_id=top["id"])
    assert reply["parent_id"] == top["id"]
    # Responder a RESPOSTA: o comentario novo fica no mesmo nivel (anexo ao de topo).
    deeper = await new_comment(client, ana, post_id, "resposta da resposta", reply["id"])
    assert deeper["parent_id"] == top["id"]
    assert str((await row(deeper["id"])).parent_id) == top["id"]
    page = await items(client, ana, post_id)
    assert [c["id"] for c in page] == [top["id"]]
    assert [c["id"] for c in page[0]["replies"]] == [reply["id"], deeper["id"]]


async def test_parent_from_another_post_or_missing_is_422_without_revealing_it(client):
    ana, bia, _ = await trio(client)
    post_id = await post_of(client, ana)
    other_post = await post_of(client, ana)
    foreign = await new_comment(client, bia, other_post)
    r1 = await comment(client, bia, post_id, parent_id=foreign["id"])
    r2 = await comment(client, bia, post_id, parent_id=str(uuid4()))
    assert r1.status_code == r2.status_code == 422
    assert r1.json() == r2.json() == {"detail": INVALID_PARENT}
    assert len(await items(client, ana, post_id)) == 0


async def test_cannot_reply_to_a_deleted_hidden_or_blocked_parent(client):
    ana, bia, carol = await trio(client)
    post_id = await post_of(client, ana)
    deleted = await new_comment(client, bia, post_id)
    assert (await delete(client, bia, deleted["id"])).status_code == 204
    hidden = await new_comment(client, bia, post_id)
    await set_comment(hidden["id"], hidden_at=START)
    blocked = await new_comment(client, bia, post_id)
    await block(client, carol, bia)
    for parent in (deleted, hidden, blocked):
        r = await comment(client, carol, post_id, parent_id=parent["id"])
        assert r.status_code == 422 and r.json() == {"detail": INVALID_PARENT}, parent
    # O proprio autor de um comentario oculto ainda pode responder a ele.
    assert (await comment(client, bia, post_id, parent_id=hidden["id"])).status_code == 201


async def reply_to_reply_setup(client):
    ana, bia, carol = await trio(client)
    post_id = await post_of(client, ana)
    top = await new_comment(client, bia, post_id, "topo")
    reply = await new_comment(client, carol, post_id, "resposta", top["id"])
    return ana, bia, carol, post_id, top, reply


async def test_reply_to_a_reply_under_a_hidden_top_is_422(client):
    ana, bia, carol, post_id, top, reply = await reply_to_reply_setup(client)
    await set_comment(top["id"], hidden_at=START)
    r = await comment(client, ana, post_id, "nao deve entrar", reply["id"])
    assert r.status_code == 422 and r.json() == {"detail": INVALID_PARENT}
    # O autor do topo oculto ainda enxerga o proprio topo: pode responder.
    assert (await comment(client, bia, post_id, "ok", reply["id"])).status_code == 201
    assert await comment_count(client, carol, post_id) == 2  # topo oculto fora; resposta + nova


@pytest.mark.parametrize("direction", ["viewer_blocked_author", "author_blocked_viewer"])
async def test_reply_to_a_reply_under_a_blocked_authors_top_is_422(client, direction):
    ana, bia, carol, post_id, top, reply = await reply_to_reply_setup(client)
    if direction == "viewer_blocked_author":
        await block(client, ana, bia)
    else:
        await block(client, bia, ana)
    # (a Ana tambem perde o post se bloqueada pelo autor do post; aqui o autor do post e ela)
    r = await comment(client, ana, post_id, "nao deve entrar", reply["id"])
    assert r.status_code == 422 and r.json() == {"detail": INVALID_PARENT}
    assert (await row(top["id"])).deleted_at is None
    assert len(await rows_of_post(post_id)) == 2


async def test_reply_to_a_reply_under_a_deleted_top_is_allowed(client):
    ana, bia, carol, post_id, top, reply = await reply_to_reply_setup(client)
    assert (await delete(client, bia, top["id"])).status_code == 204
    created = await new_comment(client, ana, post_id, "ainda posso", reply["id"])
    assert created["parent_id"] == top["id"]
    page = await items(client, carol, post_id)
    assert placeholder(page[0]) == REMOVED
    assert [r["id"] for r in page[0]["replies"]] == [reply["id"], created["id"]]


@pytest.mark.parametrize("bad", ["", "   ", "\n\t "])
async def test_blank_body_is_422(client, bad):
    ana, bia, _ = await trio(client)
    post_id = await post_of(client, ana)
    assert (await comment(client, bia, post_id, bad)).status_code == 422
    assert await comment_count(client, ana, post_id) == 0


async def test_body_length_limits(client):
    ana, bia, _ = await trio(client)
    post_id = await post_of(client, ana)
    assert (await comment(client, bia, post_id, "a" * 2000)).status_code == 201
    assert (await comment(client, bia, post_id, "a" * 2001)).status_code == 422
    # O limite vale depois do strip: espacos nas pontas nao contam.
    assert (await comment(client, bia, post_id, "  " + "a" * 2000 + "  ")).status_code == 201
    assert (await comment(client, bia, post_id, "a\x00b")).status_code == 422
    assert (
        await client.post(f"/posts/{post_id}/comments", json={}, headers=auth(bia))
    ).status_code == 422
    extra = {"body": "oi", "author_id": ana["id"]}
    assert (
        await client.post(f"/posts/{post_id}/comments", json=extra, headers=auth(bia))
    ).status_code == 422


async def test_html_comes_back_as_plain_text(client):
    ana, bia, _ = await trio(client)
    post_id = await post_of(client, ana)
    html = '<script>alert("x")</script> <b>oi</b> & **md**'
    created = await new_comment(client, bia, post_id, html)
    assert created["body"] == html
    assert (await items(client, ana, post_id))[0]["body"] == html


@pytest.mark.parametrize(
    ("username", "birth", "word"),
    [("mia", MINOR, "nascimento"), ("noa", None, "nascimento"), (None, ADULT, "nascimento")],
    ids=["menor", "sem_data", "sem_username"],
)
async def test_non_participant_cannot_comment_but_can_read(client, username, birth, word):
    ana = await make_user(client, "ana", "public")
    post_id = await post_of(client, ana)
    await new_comment(client, ana, post_id, "do autor")
    user = await make_user(client, username, "private", birth)
    r = await comment(client, user, post_id)
    assert r.status_code == 403 and word in r.json()["detail"]
    assert "comentar" in r.json()["detail"]
    # Ler comentarios de post visivel e permitido.
    seen = await thread(client, user, post_id)
    assert seen.status_code == 200 and len(seen.json()["items"]) == 1
    assert await comment_count(client, ana, post_id) == 1


async def test_participation_is_checked_before_the_post_is_looked_up(client):
    minor = await make_user(client, "mia", "private", MINOR)
    r = await comment(client, minor, str(uuid4()))
    assert r.status_code == 403  # nao 404: a permissao vem antes de qualquer consulta


async def test_follow_and_comment_share_the_participation_rule(client):
    # Mesma funcao e mesma frase base (so o verbo muda).
    minor = await make_user(client, "mia", "private", MINOR)
    ana = await make_user(client, "ana", "public")
    post_id = await post_of(client, ana)
    seguir = await client.put("/profiles/ana/follow", headers=auth(minor))
    comentar = await comment(client, minor, post_id)
    assert seguir.status_code == comentar.status_code == 403
    assert seguir.json()["detail"].replace("seguir", "comentar") == comentar.json()["detail"]


async def test_invisible_post_is_404_to_comment_and_to_read(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana, visibility="followers")
    for r in (await comment(client, bia, post_id), await thread(client, bia, post_id)):
        assert r.status_code == 404 and r.json() == {"detail": "Post nao encontrado"}
    # Seguindo (aceito), passa a ver e a comentar.
    assert await follow(client, bia, "ana") == "accepted"
    assert (await comment(client, bia, post_id)).status_code == 201


@pytest.mark.parametrize("blocker", ["post_author", "commenter"])
async def test_block_between_commenter_and_post_author_is_404(client, blocker):
    ana, bia, _ = await trio(client)
    post_id = await post_of(client, ana)
    who, other = (ana, bia) if blocker == "post_author" else (bia, ana)
    await block(client, who, other)
    r = await comment(client, bia, post_id)
    assert r.status_code == 404 and r.json() == {"detail": "Post nao encontrado"}
    assert (await thread(client, bia, post_id)).status_code == 404
    assert await comment_count(client, ana, post_id) == 0


async def test_comment_requires_login(client):
    ana = await make_user(client, "ana", "public")
    post_id = await post_of(client, ana)
    assert (await client.post(f"/posts/{post_id}/comments", json={"body": "x"})).status_code == 401
    assert (await client.get(f"/posts/{post_id}/comments")).status_code == 401
    assert (await client.delete(f"/comments/{uuid4()}")).status_code == 401
    assert (await client.put(f"/comments/{uuid4()}/mark", json={"mark": None})).status_code == 401


async def test_comment_is_rate_limited_to_20_per_minute(client):
    ana, bia, _ = await trio(client)
    post_id = await post_of(client, ana)
    codes = [(await comment(client, bia, post_id)).status_code for _ in range(21)]
    assert codes[:20] == [201] * 20 and codes[20] == 429
    # So criar tem limite: ler e apagar continuam livres.
    assert (await thread(client, bia, post_id)).status_code == 200


# --- contagem no post -----------------------------------------------------------------------


async def test_comment_count_follows_create_delete_hidden_and_deleted(client):
    ana, bia, carol = await trio(client)
    post_id = await post_of(client, ana)
    assert await comment_count(client, bia, post_id) == 0
    top = await new_comment(client, bia, post_id)
    reply = await new_comment(client, carol, post_id, parent_id=top["id"])
    assert await comment_count(client, ana, post_id) == 2  # respostas tambem contam
    assert (await delete(client, carol, reply["id"])).status_code == 204
    assert await comment_count(client, ana, post_id) == 1
    hidden = await new_comment(client, carol, post_id)
    assert await comment_count(client, ana, post_id) == 2
    await set_comment(hidden["id"], hidden_at=START)
    assert await comment_count(client, ana, post_id) == 1  # oculto nao conta
    assert (await delete(client, bia, top["id"])).status_code == 204
    assert await comment_count(client, ana, post_id) == 0


# --- listar ---------------------------------------------------------------------------------


async def test_list_is_chronological_with_cursor_pages_of_20(client):
    ana, bia, _ = await trio(client)
    post_id = await post_of(client, ana)
    ids = await seed(post_id, bia["id"], 45)
    first = (await thread(client, ana, post_id)).json()
    assert [c["id"] for c in first["items"]] == ids[:20]  # do mais antigo ao mais novo
    assert first["next_cursor"] is not None
    second = (await thread(client, ana, post_id, first["next_cursor"])).json()
    assert [c["id"] for c in second["items"]] == ids[20:40]
    third = (await thread(client, ana, post_id, second["next_cursor"])).json()
    assert [c["id"] for c in third["items"]] == ids[40:] and third["next_cursor"] is None
    assert set(third["items"][0]) == THREAD_KEYS and third["items"][0]["replies"] == []


async def test_list_breaks_ties_by_id(client):
    ana, bia, _ = await trio(client)
    post_id = await post_of(client, ana)
    rows = [
        {
            "id": UUID(int=i + 1),
            "post_id": UUID(post_id),
            "author_id": UUID(bia["id"]),
            "body": str(i),
            "created_at": START,
        }
        for i in (2, 0, 1)
    ]
    async with SessionLocal() as s:
        await s.execute(insert(Comment), rows)
        await s.commit()
    got = [c["body"] for c in await items(client, ana, post_id)]
    assert got == ["0", "1", "2"]


async def test_replies_are_chronological_and_capped_at_50(client):
    ana, bia, _ = await trio(client)
    post_id = await post_of(client, ana)
    top = await seed(post_id, bia["id"], 2)
    replies = await seed(post_id, bia["id"], 55, parent_id=top[0], start=START + timedelta(hours=1))
    await seed(post_id, bia["id"], 3, parent_id=top[1], start=START + timedelta(hours=2))
    page = await items(client, ana, post_id)
    assert [c["id"] for c in page[0]["replies"]] == replies[:50]
    assert len(page[1]["replies"]) == 3
    assert all(r["parent_id"] == top[0] for r in page[0]["replies"])
    assert all("replies" not in r for r in page[0]["replies"])  # um nivel so


async def test_blocked_authors_vanish_in_both_directions(client):
    ana, bia, carol = await trio(client)
    dave = await make_user(client, "dave")
    post_id = await post_of(client, ana)
    mine = await new_comment(client, bia, post_id, "da bia")
    theirs = await new_comment(client, carol, post_id, "da carol")
    other = await new_comment(client, dave, post_id, "do dave")
    reply = await new_comment(client, carol, post_id, "resposta da carol", mine["id"])
    await block(client, bia, carol)  # bia bloqueou carol
    await block(client, dave, bia)  # dave bloqueou bia
    seen = await items(client, bia, post_id)
    assert [c["id"] for c in seen] == [mine["id"]] and seen[0]["replies"] == []
    # Quem nao tem vinculo ve todos.
    ana_sees = await items(client, ana, post_id)
    assert [c["id"] for c in ana_sees] == [mine["id"], theirs["id"], other["id"]]
    assert [r["id"] for r in ana_sees[0]["replies"]] == [reply["id"]]
    # Carol (bloqueada por bia) tambem nao le o texto da bia: o topo vira "removido" porque a
    # resposta dela esta embaixo (o topo da propria carol continua normal).
    carol_page = await items(client, carol, post_id)
    assert [c["id"] for c in carol_page] == [mine["id"], theirs["id"], other["id"]]
    assert carol_page[0]["status"] == "removido" and carol_page[0]["body"] is None
    assert carol_page[0]["author"] is None and carol_page[1]["body"] == "da carol"
    assert [r["id"] for r in carol_page[0]["replies"]] == [reply["id"]]
    assert "da bia" not in (await thread(client, carol, post_id)).text


async def test_hidden_comment_shows_only_to_its_author_as_em_analise(client):
    ana, bia, carol = await trio(client)
    post_id = await post_of(client, ana)
    top = await new_comment(client, bia, post_id, "oculto")
    ok = await new_comment(client, carol, post_id, "normal")
    await set_comment(top["id"], hidden_at=START)
    assert [c["id"] for c in await items(client, ana, post_id)] == [ok["id"]]
    assert [c["id"] for c in await items(client, carol, post_id)] == [ok["id"]]
    own = await items(client, bia, post_id)
    assert [c["id"] for c in own] == [top["id"], ok["id"]]
    assert own[0]["status"] == "em_analise" and own[0]["body"] == "oculto"
    assert own[1]["status"] == "visible"


async def test_hidden_reply_shows_only_to_its_author(client):
    ana, bia, carol = await trio(client)
    post_id = await post_of(client, ana)
    top = await new_comment(client, ana, post_id)
    reply = await new_comment(client, bia, post_id, "oculta", top["id"])
    await set_comment(reply["id"], hidden_at=START)
    assert (await items(client, carol, post_id))[0]["replies"] == []
    mine = (await items(client, bia, post_id))[0]["replies"]
    assert [(r["id"], r["status"]) for r in mine] == [(reply["id"], "em_analise")]


async def test_post_hidden_and_comment_hidden_are_independent(client):
    ana, bia, carol = await trio(client)
    post_id = await post_of(client, ana)
    visible = await new_comment(client, bia, post_id)
    # Post oculto: so o autor ve o post (e le os comentarios); os outros recebem 404.
    await set_post(post_id, hidden_at=START)
    assert (await thread(client, carol, post_id)).status_code == 404
    assert [c["id"] for c in await items(client, ana, post_id)] == [visible["id"]]
    # Post de volta e comentario oculto: o post segue visivel, so o comentario some.
    await set_post(post_id, hidden_at=None)
    await set_comment(visible["id"], hidden_at=START)
    assert (await thread(client, carol, post_id)).json()["items"] == []
    assert (await client.get(f"/posts/{post_id}", headers=auth(carol))).status_code == 200


async def test_removed_top_comment_with_replies_shows_as_removido_without_author(client):
    ana, bia, carol = await trio(client)
    post_id = await post_of(client, ana)
    top = await new_comment(client, bia, post_id, "vou apagar")
    reply = await new_comment(client, carol, post_id, "ainda vale", top["id"])
    assert (await delete(client, bia, top["id"])).status_code == 204
    for viewer in (ana, bia, carol):
        page = await items(client, viewer, post_id)
        assert len(page) == 1 and set(page[0]) == THREAD_KEYS
        assert page[0]["id"] == top["id"]
        assert page[0]["body"] is None and page[0]["status"] == "removido"
        assert page[0]["author"] is None and page[0]["mark"] is None
        assert [r["id"] for r in page[0]["replies"]] == [reply["id"]]
        assert "vou apagar" not in (await thread(client, viewer, post_id)).text


async def test_removed_comment_without_replies_vanishes(client):
    ana, bia, _ = await trio(client)
    post_id = await post_of(client, ana)
    top = await new_comment(client, bia, post_id)
    reply = await new_comment(client, ana, post_id, "r", top["id"])
    assert (await delete(client, bia, top["id"])).status_code == 204
    assert len(await items(client, ana, post_id)) == 1  # ainda tem a resposta
    assert (await delete(client, ana, reply["id"])).status_code == 204
    assert await items(client, ana, post_id) == []  # sem respostas: some


async def test_removed_top_comment_whose_replies_are_all_invisible_vanishes(client):
    ana, bia, carol = await trio(client)
    post_id = await post_of(client, ana)
    top = await new_comment(client, bia, post_id)
    await new_comment(client, carol, post_id, "r", top["id"])
    await delete(client, bia, top["id"])
    assert len(await items(client, ana, post_id)) == 1
    await block(client, ana, carol)  # a unica resposta passa a ser invisivel para a Ana
    assert await items(client, ana, post_id) == []


async def test_deleted_reply_disappears_from_the_thread(client):
    ana, bia, _ = await trio(client)
    post_id = await post_of(client, ana)
    top = await new_comment(client, ana, post_id)
    reply = await new_comment(client, bia, post_id, "r", top["id"])
    assert (await delete(client, bia, reply["id"])).status_code == 204
    assert (await items(client, ana, post_id))[0]["replies"] == []


PLACEHOLDER_FIELDS = ("parent_id", "author", "body", "mark", "status")


def placeholder(c: dict) -> dict:
    """O que o "removido" mostra, sem o que e proprio de cada linha (id, post, data)."""
    assert set(c) == THREAD_KEYS, set(c) ^ THREAD_KEYS
    return {k: c[k] for k in PLACEHOLDER_FIELDS}


REMOVED = {"parent_id": None, "author": None, "body": None, "mark": None, "status": "removido"}


async def test_top_by_blocked_author_becomes_removido_and_keeps_third_party_replies(client):
    ana, bia, carol = await trio(client)
    dave = await make_user(client, "dave")
    post_id = await post_of(client, ana)
    top = await new_comment(client, bia, post_id, "texto da bia")
    reply = await new_comment(client, carol, post_id, "resposta da carol", top["id"])
    await block(client, dave, bia)  # o visitante (dave) bloqueou o autor do topo
    page = await items(client, dave, post_id)
    assert [c["id"] for c in page] == [top["id"]]
    assert placeholder(page[0]) == REMOVED
    assert [r["id"] for r in page[0]["replies"]] == [reply["id"]]
    assert "texto da bia" not in (await thread(client, dave, post_id)).text
    # Quem nao bloqueou continua vendo o comentario original, normalmente.
    original = (await items(client, ana, post_id))[0]
    assert original["body"] == "texto da bia" and original["status"] == "visible"
    assert original["author"]["id"] == bia["id"]


async def test_top_by_author_who_blocked_the_viewer_becomes_removido_too(client):
    ana, bia, carol = await trio(client)
    dave = await make_user(client, "dave")
    post_id = await post_of(client, ana)
    top = await new_comment(client, bia, post_id, "texto da bia")
    reply = await new_comment(client, carol, post_id, "resposta da carol", top["id"])
    await block(client, bia, dave)  # o autor do topo bloqueou o visitante
    page = await items(client, dave, post_id)
    assert [c["id"] for c in page] == [top["id"]]
    assert placeholder(page[0]) == REMOVED
    assert [r["id"] for r in page[0]["replies"]] == [reply["id"]]
    assert "texto da bia" not in (await thread(client, dave, post_id)).text
    assert (await items(client, ana, post_id))[0]["body"] == "texto da bia"


async def test_hidden_top_is_removido_for_others_and_em_analise_for_its_author(client):
    ana, bia, carol = await trio(client)
    post_id = await post_of(client, ana)
    top = await new_comment(client, bia, post_id, "texto oculto")
    reply = await new_comment(client, carol, post_id, "resposta", top["id"])
    await set_comment(top["id"], hidden_at=START)
    for viewer in (ana, carol):
        page = await items(client, viewer, post_id)
        assert [c["id"] for c in page] == [top["id"]]
        assert placeholder(page[0]) == REMOVED
        assert [r["id"] for r in page[0]["replies"]] == [reply["id"]]
        assert "texto oculto" not in (await thread(client, viewer, post_id)).text
    own = (await items(client, bia, post_id))[0]
    assert own["status"] == "em_analise" and own["body"] == "texto oculto"
    assert own["author"]["id"] == bia["id"]
    assert [r["id"] for r in own["replies"]] == [reply["id"]]


async def test_accepted_solution_under_a_blocked_top_is_still_shown(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    carol = await make_user(client, "carol")
    dave = await make_user(client, "dave")
    post_id = await post_of(client, ana, kind="doubt")
    top = await new_comment(client, bia, post_id, "a duvida continua")
    solution = await new_comment(client, carol, post_id, "a solucao", top["id"])
    assert (await mark(client, ana, solution["id"], "accepted")).status_code == 200
    await block(client, dave, bia)
    page = await items(client, dave, post_id)
    assert placeholder(page[0]) == REMOVED
    [shown] = page[0]["replies"]
    assert shown["id"] == solution["id"] and shown["mark"] == "accepted"
    assert shown["body"] == "a solucao" and shown["author"]["id"] == carol["id"]


async def test_replies_of_a_blocked_author_stay_hidden_under_the_placeholder(client):
    ana, bia, carol = await trio(client)
    dave = await make_user(client, "dave")
    post_id = await post_of(client, ana)
    top = await new_comment(client, carol, post_id, "topo")
    mine = await new_comment(client, bia, post_id, "da bia", top["id"])
    other = await new_comment(client, ana, post_id, "da ana", top["id"])
    await block(client, dave, bia)
    page = await items(client, dave, post_id)
    assert page[0]["body"] == "topo"  # o topo e da carol: normal
    assert [r["id"] for r in page[0]["replies"]] == [other["id"]]
    assert mine["id"] not in (await thread(client, dave, post_id)).text


async def test_hidden_tops_without_replies_take_no_page_slot(client):
    ana, bia, carol = await trio(client)
    post_id = await post_of(client, ana)
    for cid in await seed(post_id, bia["id"], 5, start=START, prefix="oculto"):
        await set_comment(cid, hidden_at=START)
    visible = await seed(post_id, bia["id"], 21, start=START + timedelta(hours=1), prefix="ok")
    first = (await thread(client, carol, post_id)).json()
    assert [c["id"] for c in first["items"]] == visible[:20]
    assert first["next_cursor"] is not None
    second = (await thread(client, carol, post_id, first["next_cursor"])).json()
    assert [c["id"] for c in second["items"]] == visible[20:] and second["next_cursor"] is None


async def test_dropped_tops_do_not_consume_page_slots(client):
    ana, bia, carol = await trio(client)
    dave = await make_user(client, "dave")
    post_id = await post_of(client, ana)
    # 5 topos de uma autora que o dave bloqueou (sem respostas) vem ANTES de 21 visiveis.
    await seed(post_id, bia["id"], 5, start=START, prefix="bloq")
    visible = await seed(post_id, carol["id"], 21, start=START + timedelta(hours=1), prefix="ok")
    await block(client, dave, bia)
    first = (await thread(client, dave, post_id)).json()
    assert [c["id"] for c in first["items"]] == visible[:20]  # a pagina 1 se enche
    assert first["next_cursor"] is not None
    second = (await thread(client, dave, post_id, first["next_cursor"])).json()
    assert [c["id"] for c in second["items"]] == visible[20:] and second["next_cursor"] is None


async def test_unreadable_placeholder_is_identical_to_the_deleted_one(client):
    ana, bia, carol = await trio(client)
    dave = await make_user(client, "dave")
    post_id = await post_of(client, ana)
    deleted = await new_comment(client, bia, post_id, "apagado")
    hidden = await new_comment(client, bia, post_id, "oculto")
    blocked = await new_comment(client, carol, post_id, "bloqueado")
    for top in (deleted, hidden, blocked):
        await new_comment(client, ana, post_id, "resposta", top["id"])
    assert (await delete(client, bia, deleted["id"])).status_code == 204
    await set_comment(hidden["id"], hidden_at=START)
    await block(client, dave, carol)
    page = await items(client, dave, post_id)
    assert [c["id"] for c in page] == [deleted["id"], hidden["id"], blocked["id"]]
    shapes = [placeholder(c) for c in page]
    assert shapes[0] == shapes[1] == shapes[2] == REMOVED
    assert [set(c) for c in page] == [THREAD_KEYS] * 3
    assert [set(c["replies"][0]) for c in page] == [COMMENT_KEYS] * 3


async def test_list_query_count_stays_constant_with_placeholders(client):
    ana, bia, carol = await trio(client)
    dave = await make_user(client, "dave")
    post_id = await post_of(client, ana)
    await block(client, dave, carol)

    async def fill(n: int, offset: int) -> None:
        start = START + timedelta(days=offset)
        tops = await seed(post_id, bia["id"], n, start=start)
        for i, top in enumerate(tops):
            await seed(post_id, ana["id"], 2, parent_id=top, start=start + timedelta(hours=i))
        # Um terco dos topos e de uma autora bloqueada ou oculto, ainda com respostas legiveis.
        for i, top in enumerate(tops[::3]):
            if i % 2:
                await set_comment(top, hidden_at=START)
            else:
                await set_comment(top, author_id=UUID(carol["id"]))

    async def measure() -> tuple[int, int]:
        total, r = await count_queries(thread(client, dave, post_id))
        assert r.status_code == 200, r.text
        page = r.json()["items"]
        assert all(len(c["replies"]) == 2 for c in page)
        assert any(c["status"] == "removido" for c in page)
        return total, len(page)

    await fill(6, 0)
    with_6, _ = await measure()
    await fill(14, 1)
    with_20, n = await measure()
    assert n == 20
    print(f"consultas com removidos: {with_6} (6 topos), {with_20} (20 topos)")
    assert with_20 <= 5 and with_20 == with_6, (with_6, with_20)


async def test_bad_cursor_is_422(client):
    ana, _, _ = await trio(client)
    post_id = await post_of(client, ana)
    assert (await thread(client, ana, post_id, "lixo")).status_code == 422


async def test_list_has_no_n_plus_one(client):
    ana, bia, carol = await trio(client)
    post_id = await post_of(client, ana)

    async def fill(n: int, offset: int) -> None:
        start = START + timedelta(days=offset)
        tops = await seed(post_id, bia["id"], n, start=start)
        for i, top in enumerate(tops):
            await seed(post_id, carol["id"], 3, parent_id=top, start=start + timedelta(hours=i))

    async def measure() -> tuple[int, int]:
        total, r = await count_queries(thread(client, ana, post_id))
        assert r.status_code == 200, r.text
        page = r.json()["items"]
        assert all(len(c["replies"]) == 3 for c in page)
        assert all(c["author"]["username"] == "bia" for c in page)
        return total, len(page)

    await fill(5, 0)
    with_5, n = await measure()
    assert n == 5
    await fill(15, 1)
    with_20, n = await measure()
    assert n == 20
    print(f"consultas: {with_5} (5 comentarios), {with_20} (20 comentarios)")
    assert with_20 <= 5, with_20  # tudo contado: usuario logado, post, topo, respostas, autores
    assert with_20 == with_5


# --- apagar ---------------------------------------------------------------------------------


async def test_author_deletes_own_comment(client):
    ana, bia, _ = await trio(client)
    post_id = await post_of(client, ana)
    created = await new_comment(client, bia, post_id)
    r = await delete(client, bia, created["id"])
    assert r.status_code == 204 and r.content == b""
    assert (await row(created["id"])).deleted_at is not None  # logico: a linha continua
    assert await items(client, ana, post_id) == []


async def test_post_author_deletes_someone_elses_comment(client):
    ana, bia, _ = await trio(client)
    post_id = await post_of(client, ana)
    created = await new_comment(client, bia, post_id)
    assert (await delete(client, ana, created["id"])).status_code == 204
    assert (await row(created["id"])).deleted_at is not None


async def test_third_party_cannot_delete_and_gets_the_same_404(client):
    ana, bia, carol = await trio(client)
    post_id = await post_of(client, ana)
    created = await new_comment(client, bia, post_id)
    r = await delete(client, carol, created["id"])
    missing = await delete(client, carol, str(uuid4()))
    assert r.status_code == missing.status_code == 404
    assert r.json() == missing.json() == NOT_FOUND
    assert (await row(created["id"])).deleted_at is None


async def test_deleting_twice_is_404(client):
    ana, bia, _ = await trio(client)
    post_id = await post_of(client, ana)
    created = await new_comment(client, bia, post_id)
    assert (await delete(client, bia, created["id"])).status_code == 204
    first = (await row(created["id"])).deleted_at
    assert (await delete(client, bia, created["id"])).status_code == 404
    assert (await delete(client, ana, created["id"])).status_code == 404
    assert (await row(created["id"])).deleted_at == first


async def test_deleting_a_top_comment_keeps_its_replies(client):
    ana, bia, carol = await trio(client)
    post_id = await post_of(client, ana)
    top = await new_comment(client, bia, post_id)
    reply = await new_comment(client, carol, post_id, "r", top["id"])
    assert (await delete(client, bia, top["id"])).status_code == 204
    assert (await row(reply["id"])).deleted_at is None
    assert await comment_count(client, ana, post_id) == 1


async def test_deleting_clears_the_mark(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana, kind="doubt")
    created = await new_comment(client, bia, post_id)
    assert (await mark(client, ana, created["id"], "accepted")).status_code == 200
    assert (await delete(client, bia, created["id"])).status_code == 204
    assert (await row(created["id"])).mark is None


async def test_block_beats_the_post_authors_right_to_delete(client):
    ana, bia, _ = await trio(client)
    post_id = await post_of(client, ana)
    created = await new_comment(client, bia, post_id)
    await block(client, ana, bia)
    # A Ana bloqueou a Bia: o comentario dela nao existe para a Ana, nem para apagar.
    r = await delete(client, ana, created["id"])
    assert r.status_code == 404 and r.json() == NOT_FOUND
    assert (await row(created["id"])).deleted_at is None
    # E a Bia, bloqueada, nao ve o post: tambem nao apaga o proprio comentario.
    assert (await delete(client, bia, created["id"])).status_code == 404


async def test_hidden_comment_cannot_be_deleted_by_the_post_author(client):
    ana, bia, _ = await trio(client)
    post_id = await post_of(client, ana)
    created = await new_comment(client, bia, post_id)
    await set_comment(created["id"], hidden_at=START)
    assert (await delete(client, ana, created["id"])).status_code == 404
    assert (await delete(client, bia, created["id"])).status_code == 204  # o autor apaga


# --- marcas ---------------------------------------------------------------------------------


async def doubt(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    carol = await make_user(client, "carol")
    return ana, bia, carol, await post_of(client, ana, kind="doubt")


async def test_post_author_marks_helpful_and_accepted(client):
    ana, bia, carol, post_id = await doubt(client)
    a = await new_comment(client, bia, post_id, "a")
    b = await new_comment(client, carol, post_id, "b")
    r = await mark(client, ana, a["id"], "helpful")
    assert r.status_code == 200 and set(r.json()) == COMMENT_KEYS
    assert r.json()["mark"] == "helpful" and r.json()["id"] == a["id"]
    assert (await mark(client, ana, b["id"], "helpful")).json()["mark"] == "helpful"  # varias
    shown = await items(client, carol, post_id)
    assert [c["mark"] for c in shown] == ["helpful", "helpful"]
    r = await mark(client, ana, a["id"], "accepted")
    assert r.status_code == 200 and r.json()["mark"] == "accepted"
    assert (await row(b["id"])).mark == "helpful"


async def test_accepted_is_unique_and_marking_another_replaces_it(client):
    ana, bia, carol, post_id = await doubt(client)
    a = await new_comment(client, bia, post_id, "a")
    b = await new_comment(client, carol, post_id, "b")
    assert (await mark(client, ana, a["id"], "accepted")).status_code == 200
    assert (await mark(client, ana, b["id"], "accepted")).status_code == 200
    assert (await row(a["id"])).mark is None
    assert (await row(b["id"])).mark == "accepted"
    assert [c["mark"] for c in await items(client, bia, post_id)] == [None, "accepted"]
    # Repetir a mesma marca e inofensivo.
    assert (await mark(client, ana, b["id"], "accepted")).json()["mark"] == "accepted"


async def test_mark_null_clears_and_helpful_frees_the_accepted_slot(client):
    ana, bia, carol, post_id = await doubt(client)
    a = await new_comment(client, bia, post_id, "a")
    b = await new_comment(client, carol, post_id, "b")
    await mark(client, ana, a["id"], "accepted")
    assert (await mark(client, ana, a["id"], "helpful")).json()["mark"] == "helpful"
    assert (await mark(client, ana, b["id"], "accepted")).status_code == 200
    assert (await row(a["id"])).mark == "helpful"
    cleared = await mark(client, ana, b["id"], None)
    assert cleared.status_code == 200 and cleared.json()["mark"] is None
    assert (await row(b["id"])).mark is None


async def test_a_reply_can_be_marked(client):
    ana, bia, carol, post_id = await doubt(client)
    top = await new_comment(client, bia, post_id)
    reply = await new_comment(client, carol, post_id, "solucao", top["id"])
    assert (await mark(client, ana, reply["id"], "accepted")).json()["mark"] == "accepted"
    assert (await items(client, bia, post_id))[0]["replies"][0]["mark"] == "accepted"


async def test_only_the_post_author_marks_and_others_get_404(client):
    ana, bia, carol, post_id = await doubt(client)
    created = await new_comment(client, bia, post_id)
    for who in (bia, carol):  # inclusive o autor do comentario
        r = await mark(client, who, created["id"], "accepted")
        missing = await mark(client, who, str(uuid4()), "accepted")
        assert r.status_code == missing.status_code == 404
        assert r.json() == missing.json() == NOT_FOUND
    assert (await row(created["id"])).mark is None


@pytest.mark.parametrize("kind", ["text", "question", "summary"])
async def test_mark_only_on_doubt_posts(client, kind):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    fields = {"question": {"statement": "Quanto e 1+1?"}} if kind == "question" else {}
    post_id = await post_of(client, ana, kind=kind, **fields)
    created = await new_comment(client, bia, post_id)
    for value in ("helpful", "accepted", None):
        r = await mark(client, ana, created["id"], value)
        assert r.status_code == 422, (kind, value, r.text)
    assert (await row(created["id"])).mark is None


@pytest.mark.parametrize(
    "payload", [{"mark": "best"}, {}, {"mark": 1}, {"mark": "helpful", "x": 1}]
)
async def test_invalid_mark_payload_is_422(client, payload):
    ana, bia, _, post_id = await doubt(client)
    created = await new_comment(client, bia, post_id)
    r = await client.put(f"/comments/{created['id']}/mark", json=payload, headers=auth(ana))
    assert r.status_code == 422


async def test_deleted_or_hidden_comment_cannot_be_marked(client):
    ana, bia, carol, post_id = await doubt(client)
    gone = await new_comment(client, bia, post_id)
    await delete(client, bia, gone["id"])
    hidden = await new_comment(client, carol, post_id)
    await set_comment(hidden["id"], hidden_at=START)
    for target in (gone, hidden):
        assert (await mark(client, ana, target["id"], "accepted")).status_code == 404


async def test_mark_does_not_change_anything_else(client):
    ana, bia, _, post_id = await doubt(client)
    created = await new_comment(client, bia, post_id, "texto")
    marked = (await mark(client, ana, created["id"], "accepted")).json()
    assert marked["body"] == "texto" and marked["author"]["id"] == bia["id"]
    assert marked["created_at"] == created["created_at"]
    assert await comment_count(client, ana, post_id) == 1


async def test_concurrent_accepted_marks_leave_one(client, slow_commit):
    ana, bia, carol, post_id = await doubt(client)
    ids = await seed(post_id, bia["id"], 3)
    # Tres marcas `accepted` ao mesmo tempo, em comentarios diferentes: so uma sobra e
    # nenhuma requisicao falha (sem 500 pelo indice unico parcial).
    results = await asyncio.gather(*[mark(client, ana, cid, "accepted") for cid in ids])
    assert [r.status_code for r in results] == [200] * 3, [r.text for r in results]
    async with SessionLocal() as s:
        accepted = list(
            await s.scalars(
                select(Comment.id).where(
                    Comment.post_id == UUID(post_id), Comment.mark == "accepted"
                )
            )
        )
    assert len(accepted) == 1
    shown = [c["mark"] for c in await items(client, carol, post_id)]
    assert shown.count("accepted") == 1


# --- porta unica (get_visible_comment) -------------------------------------------------------


async def _viewer(session: AsyncSession, user: dict) -> User:
    return await session.get(User, UUID(user["id"]))


async def test_get_visible_comment_is_the_single_door(client):
    ana, bia, carol = await trio(client)
    post_id = await post_of(client, ana)
    created = await new_comment(client, bia, post_id)
    async with SessionLocal() as s:
        found = await get_visible_comment(s, await _viewer(s, carol), UUID(created["id"]))
        assert str(found.id) == created["id"]
        with pytest.raises(HTTPException) as exc:
            await get_visible_comment(s, await _viewer(s, carol), uuid4())
        assert exc.value.status_code == 404 and exc.value.detail == NOT_FOUND["detail"]
    await set_comment(created["id"], hidden_at=START)
    async with SessionLocal() as s:
        # Oculto: so o autor do comentario passa (nem o autor do post).
        assert await get_visible_comment(s, await _viewer(s, bia), UUID(created["id"]))
        for who in (ana, carol):
            with pytest.raises(HTTPException) as exc:
                await get_visible_comment(s, await _viewer(s, who), UUID(created["id"]))
            assert exc.value.status_code == 404
    await set_comment(created["id"], hidden_at=None, deleted_at=START)
    async with SessionLocal() as s:
        for who in (ana, bia, carol):  # apagado: 404 para todos, inclusive o autor
            with pytest.raises(HTTPException):
                await get_visible_comment(s, await _viewer(s, who), UUID(created["id"]))


# --- autor que virou menor restrito (ADR 0005 e 0008) ----------------------------------------

BECAME_MINOR = pytest.mark.parametrize("birth_date", [MINOR, None], ids=["menor", "sem_data"])


async def named_commenter(client) -> dict:
    mia = await make_user(client, "mia", "public")
    r = await client.patch("/me", json={"display_name": "Mia Souza"}, headers=auth(mia))
    assert r.status_code == 200, r.text
    return mia


@BECAME_MINOR
async def test_comment_of_an_adult_who_became_minor_vanishes_for_others(client, birth_date):
    ana, bia, _ = await trio(client)
    mia = await named_commenter(client)
    post_id = await post_of(client, ana)
    created = await new_comment(client, mia, post_id, "texto da mia")
    before = (await thread(client, bia, post_id)).text
    assert "Mia Souza" in before and "texto da mia" in before

    await set_birth_date(client, mia, birth_date)
    for viewer in (ana, bia):  # nem o autor do post
        r = await thread(client, viewer, post_id)
        assert r.status_code == 200 and r.json()["items"] == []
        for leaked in ("texto da mia", "Mia Souza", "mia", mia["id"]):
            assert leaked not in r.text
    # O proprio autor continua lendo o seu.
    assert [(c["id"], c["body"]) for c in await items(client, mia, post_id)] == [
        (created["id"], "texto da mia")
    ]


@BECAME_MINOR
async def test_top_of_an_author_who_became_minor_is_removido_with_readable_replies(
    client, birth_date
):
    ana, bia, _ = await trio(client)
    mia = await named_commenter(client)
    post_id = await post_of(client, ana)
    top = await new_comment(client, mia, post_id, "texto da mia")
    reply = await new_comment(client, bia, post_id, "resposta da bia", top["id"])
    await set_birth_date(client, mia, birth_date)

    page = await items(client, ana, post_id)
    assert [c["id"] for c in page] == [top["id"]]
    assert placeholder(page[0]) == REMOVED
    assert [r["id"] for r in page[0]["replies"]] == [reply["id"]]
    text = (await thread(client, ana, post_id)).text
    assert "Mia Souza" not in text and mia["id"] not in text
    # Responder ao topo, ou a resposta sob ele, tem a mesma recusa de um topo oculto.
    for parent in (top, reply):
        r = await comment(client, ana, post_id, parent_id=parent["id"])
        assert r.status_code == 422 and r.json() == {"detail": INVALID_PARENT}
    own = (await items(client, mia, post_id))[0]
    assert own["body"] == "texto da mia" and own["author"]["id"] == mia["id"]


@BECAME_MINOR
async def test_reply_of_an_author_who_became_minor_is_hidden_from_others(client, birth_date):
    ana, bia, _ = await trio(client)
    mia = await named_commenter(client)
    post_id = await post_of(client, ana)
    top = await new_comment(client, bia, post_id, "topo")
    reply = await new_comment(client, mia, post_id, "resposta da mia", top["id"])
    await set_birth_date(client, mia, birth_date)
    assert (await items(client, ana, post_id))[0]["replies"] == []
    # Topo apagado cuja unica resposta e a dela: some por inteiro (vale no alias da consulta).
    assert (await delete(client, bia, top["id"])).status_code == 204
    assert await items(client, ana, post_id) == []
    assert [r["id"] for r in (await items(client, mia, post_id))[0]["replies"]] == [reply["id"]]


@BECAME_MINOR
async def test_get_visible_comment_refuses_an_author_who_became_minor(client, birth_date):
    ana, bia, _ = await trio(client)
    mia = await named_commenter(client)
    post_id = await post_of(client, ana)
    created = await new_comment(client, mia, post_id)
    await set_birth_date(client, mia, birth_date)
    async with SessionLocal() as s:
        for who in (ana, bia):
            with pytest.raises(HTTPException) as exc:
                await get_visible_comment(s, await _viewer(s, who), UUID(created["id"]))
            assert exc.value.status_code == 404 and exc.value.detail == NOT_FOUND["detail"]
        assert await get_visible_comment(s, await _viewer(s, mia), UUID(created["id"]))


async def test_comment_of_an_adult_without_username_stays_readable(client):
    ana, bia, _ = await trio(client)
    post_id = await post_of(client, ana)
    created = await new_comment(client, bia, post_id, "continua")
    r = await client.patch("/me", json={"username": None}, headers=auth(bia))
    assert r.status_code == 200
    [shown] = await items(client, ana, post_id)
    assert shown["id"] == created["id"] and shown["body"] == "continua"
    assert shown["author"]["username"] is None


# --- foto do autor --------------------------------------------------------------------------


async def test_avatar_is_shown_only_when_the_authors_profile_is_readable(client):
    ana, bia, carol = await trio(client)
    dave = await make_user(client, "dave", "followers")
    post_id = await post_of(client, ana)
    photos = {}
    for who in (bia, carol, dave):
        photos[who["id"]] = await upload(client, who)
        r = await client.put("/me/avatar", json={"file_id": photos[who["id"]]}, headers=auth(who))
        assert r.status_code == 200, r.text
    r = await client.patch("/me", json={"profile_visibility": "public"}, headers=auth(carol))
    assert r.status_code == 200
    for who in (bia, carol, dave):
        await new_comment(client, who, post_id)

    async def seen(viewer) -> dict:
        page = await items(client, viewer, post_id)
        return {c["author"]["username"]: c["author"]["avatar_file_id"] for c in page}

    shown = await seen(ana)
    # A Bia tem perfil privado: o arquivo daria 404 para a Ana, entao o id nem sai.
    assert shown == {"bia": None, "carol": photos[carol["id"]], "dave": photos[dave["id"]]}
    for file_id, status in ((photos[bia["id"]], 404), (photos[carol["id"]], 200)):
        r = await client.get(f"/files/{file_id}/link", headers=auth(ana))
        assert r.status_code == status
    assert (await seen(bia))["bia"] == photos[bia["id"]]  # o proprio sempre ve


# --- matriz de rotas com {comment_id} -------------------------------------------------------


async def _block_row(blocker_id: str, blocked_id: str) -> None:
    async with SessionLocal() as s:
        await s.execute(
            insert(Block).values(blocker_id=UUID(blocker_id), blocked_id=UUID(blocked_id))
        )
        await s.commit()


# cenario -> (quem faz a chamada, quem escreveu o comentario), usando ana (autora do post),
# bia e carol. O comentario nasce com o post ainda visivel e o cenario o esconde depois.
SCENARIOS = {
    "followers_not_following": ("bia", "bia"),
    "private_profile": ("bia", "bia"),
    "blocked_by_post_author": ("bia", "bia"),
    "post_deleted_viewer_is_comment_author": ("bia", "bia"),
    "post_deleted_viewer_is_post_author": ("ana", "bia"),
    "post_hidden": ("bia", "bia"),
    "comment_author_blocked_the_viewer": ("ana", "carol"),
    "viewer_blocked_the_comment_author": ("ana", "carol"),
    "comment_deleted": ("ana", "bia"),
    "comment_hidden": ("ana", "carol"),
    "comment_author_became_minor": ("ana", "carol"),
    "comment_author_erased_birth_date": ("ana", "carol"),
}


@pytest.mark.parametrize("scenario", SCENARIOS)
@pytest.mark.parametrize("route", COMMENT_ROUTES, ids=route_id)
async def test_every_comment_route_returns_404_when_not_visible(client, route, scenario):
    ana = await make_user(client, "ana", "public")
    people = {"ana": ana, "bia": await make_user(client, "bia")}
    people["carol"] = await make_user(client, "carol")
    post_id = await post_of(client, ana, kind="doubt")
    viewer_name, writer_name = SCENARIOS[scenario]
    created = await new_comment(client, people[writer_name], post_id)
    comment_id = created["id"]
    if scenario == "followers_not_following":
        await set_post(post_id, visibility="followers")
    elif scenario == "private_profile":
        patch = await client.patch("/me", json={"profile_visibility": "private"}, headers=auth(ana))
        assert patch.status_code == 200
    elif scenario == "blocked_by_post_author":
        await block(client, ana, people["bia"])
    elif scenario.startswith("post_deleted"):
        assert (await client.delete(f"/posts/{post_id}", headers=auth(ana))).status_code == 204
    elif scenario == "post_hidden":
        await set_post(post_id, hidden_at=START)
    elif scenario == "comment_author_blocked_the_viewer":
        await _block_row(people["carol"]["id"], ana["id"])
    elif scenario == "viewer_blocked_the_comment_author":
        await _block_row(ana["id"], people["carol"]["id"])
    elif scenario == "comment_deleted":
        assert (await delete(client, people["bia"], comment_id)).status_code == 204
    elif scenario == "comment_hidden":
        await set_comment(comment_id, hidden_at=START)
    elif scenario == "comment_author_became_minor":
        await set_birth_date(client, people["carol"], MINOR)
    elif scenario == "comment_author_erased_birth_date":
        await set_birth_date(client, people["carol"], None)

    method, path, body = route
    viewer = people[viewer_name]
    r = await client.request(
        method,
        path.format(comment_id=comment_id),
        json=_fill(body, comment_id=comment_id),
        headers=auth(viewer),
    )
    assert r.status_code == 404, r.text
    # Mesma resposta de um comentario que nao existe: nada revela o motivo.
    other = uuid4()
    missing = await client.request(
        method,
        path.format(comment_id=other),
        json=_fill(body, comment_id=other),
        headers=auth(viewer),
    )
    assert missing.status_code == 404 and r.json() == missing.json() == NOT_FOUND
    assert "bloq" not in r.text.lower()
    # E nada mudou.
    stored = await row(comment_id)
    assert stored.mark is None
    assert (stored.deleted_at is not None) == (scenario == "comment_deleted")
    async with SessionLocal() as s:  # e nenhuma denuncia ficou gravada
        assert await s.scalar(select(func.count()).select_from(Report)) == 0


def _fill(body: dict | None, **ids) -> dict | None:
    """Preenche `{comment_id}` nos textos do corpo (o alvo da denuncia vai no corpo)."""
    if body is None:
        return None
    return {k: v.format(**ids) if isinstance(v, str) else v for k, v in body.items()}
