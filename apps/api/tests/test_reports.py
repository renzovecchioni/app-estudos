"""Denuncias, ocultacao automatica e script do operador (Fase 4, Task 12)."""

import asyncio
import sys
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.db import SessionLocal
from estudos.modules.moderation import service
from estudos.modules.moderation.models import Report
from estudos.modules.social.models import Comment, Post
from estudos.modules.users.models import User
from tests.conftest import auth
from tests.test_comments import items, new_comment, set_comment
from tests.test_follows import MINOR, make_user
from tests.test_posts_create import publish, upload
from tests.test_posts_read import get_post, link, profile_posts, set_post

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import reports as reports_script  # noqa: E402

RECEIVED = {"status": "received"}
POST_NOT_FOUND = {"detail": "Post nao encontrado"}
COMMENT_NOT_FOUND = {"detail": "Comentario nao encontrado"}
PROFILE_NOT_FOUND = {"detail": "Perfil nao encontrado"}


# --- ajudas ---------------------------------------------------------------------------------


async def report(client, who, target_type, target_id, reason="spam", **extra):
    body = {"target_type": target_type, "target_id": str(target_id), "reason": reason, **extra}
    return await client.post("/reports", json=body, headers=auth(who))


async def post_of(client, who, **fields) -> str:
    r = await publish(client, who, **fields)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def report_rows() -> list[Report]:
    async with SessionLocal() as s:
        return list(await s.scalars(select(Report).order_by(Report.created_at, Report.id)))


async def hidden_at(model, target_id: str):
    async with SessionLocal() as s:
        return (await s.get(model, UUID(target_id))).hidden_at


async def people(client, n: int) -> list[dict]:
    return [await make_user(client, f"u{uuid4().hex[:12]}") for _ in range(n)]


@pytest.fixture
def slow_commit(monkeypatch):
    """Alarga a janela entre gravar e confirmar: sem travar o alvo, as contagens nao se veem."""
    original = AsyncSession.commit

    async def commit(self):
        await asyncio.sleep(0.15)
        await original(self)

    monkeypatch.setattr(AsyncSession, "commit", commit)


# --- denunciar ------------------------------------------------------------------------------


async def test_report_post_comment_and_user(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana)
    comment_id = (await new_comment(client, ana, post_id))["id"]
    for target_type, target_id in (("post", post_id), ("comment", comment_id), ("user", ana["id"])):
        r = await report(client, bia, target_type, target_id, "abuso", details="Ofende a turma")
        assert r.status_code == 201, r.text
        assert r.json() == RECEIVED
    stored = await report_rows()
    assert [(x.target_type, str(x.target_id)) for x in stored] == [
        ("post", post_id),
        ("comment", comment_id),
        ("user", ana["id"]),
    ]
    assert all(str(x.reporter_id) == bia["id"] for x in stored)
    assert all(x.reason == "abuso" and x.status == "open" for x in stored)
    assert all(x.details == "Ofende a turma" for x in stored)


async def test_details_are_optional(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana)
    assert (await report(client, bia, "post", post_id, "outro")).status_code == 201
    assert (await report_rows())[0].details is None


async def test_report_requires_login(client):
    body = {"target_type": "post", "target_id": str(uuid4()), "reason": "spam"}
    assert (await client.post("/reports", json=body)).status_code == 401


@pytest.mark.parametrize(
    "body",
    [
        {"target_type": "post", "target_id": "TARGET", "reason": "ofensivo"},
        {"target_type": "post", "target_id": "TARGET", "reason": ""},
        {"target_type": "post", "target_id": "TARGET"},
        {"target_type": "story", "target_id": "TARGET", "reason": "spam"},
        {"target_type": "post", "target_id": "nao-e-uuid", "reason": "spam"},
        {"target_type": "post", "target_id": "TARGET", "reason": "spam", "details": "x" * 501},
        {"target_type": "post", "target_id": "TARGET", "reason": "spam", "extra": 1},
    ],
)
async def test_invalid_body_is_422(client, body):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana)
    body = {k: post_id if v == "TARGET" else v for k, v in body.items()}
    r = await client.post("/reports", json=body, headers=auth(bia))
    assert r.status_code == 422, r.text
    assert await report_rows() == []


async def test_body_is_validated_before_the_target_is_looked_up(client):
    bia = await make_user(client, "bia")
    # Alvo inexistente com motivo invalido: 422 de forma, nao 404 (a forma nao depende do alvo).
    r = await report(client, bia, "post", uuid4(), "ofensivo")
    assert r.status_code == 422


async def test_details_limit_is_inclusive(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana)
    assert (await report(client, bia, "post", post_id, details="x" * 500)).status_code == 201


@pytest.mark.parametrize("reason", ["spam", "abuso", "inadequado", "menor", "outro"])
async def test_every_reason_is_accepted(client, reason):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana)
    assert (await report(client, bia, "post", post_id, reason)).status_code == 201


async def test_report_details_are_plain_text(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana)
    text = '<script>alert("x")</script>\n**negrito** &amp; [link](javascript:x)\n\tfim'
    assert (await report(client, bia, "post", post_id, details=text)).status_code == 201
    assert (await report_rows())[0].details == text  # gravado e relido sem nenhuma mudanca
    # Nenhuma resposta devolve o texto (nem a da denuncia, nem a leitura do post).
    for who in (ana, bia):
        assert "script" not in (await get_post(client, who, post_id)).text
    # Caracteres de controle (fora \n e \t) sao recusados, nao gravados.
    comment_id = (await new_comment(client, ana, post_id))["id"]
    for bad in ("a\x00b", "a\x1b[31mb", "a\rb", "a\x7fb", "a\x85b"):
        r = await report(client, bia, "comment", comment_id, details=bad)
        assert r.status_code == 422, bad
    assert len(await report_rows()) == 1


async def test_repeating_the_same_target_does_not_duplicate(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana)
    assert (await report(client, bia, "post", post_id, "spam")).status_code == 201
    r = await report(client, bia, "post", post_id, "abuso", details="de novo")
    assert r.status_code == 201 and r.json() == RECEIVED
    stored = await report_rows()
    assert len(stored) == 1 and stored[0].reason == "spam" and stored[0].details is None


async def test_concurrent_repeats_store_one_without_500(client, slow_commit):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana)
    user_target = await make_user(client, "cris", "public")
    results = await asyncio.gather(
        *[report(client, bia, "post", post_id) for _ in range(3)],
        *[report(client, bia, "user", user_target["id"]) for _ in range(3)],
    )
    assert [r.status_code for r in results] == [201] * 6, [r.text for r in results]
    assert len(await report_rows()) == 2


async def test_restricted_minor_and_user_without_username_can_report(client):
    ana = await make_user(client, "ana", "public")
    minor = await make_user(client, "teen", birth_date=MINOR)
    nameless = await make_user(client, None)
    post_id = await post_of(client, ana)
    for who in (minor, nameless):
        assert (await report(client, who, "post", post_id)).status_code == 201
        assert (await report(client, who, "user", ana["id"])).status_code == 201
    assert len(await report_rows()) == 4


async def test_report_is_rate_limited_to_10_per_minute(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana)
    codes = [(await report(client, bia, "post", post_id)).status_code for _ in range(11)]
    assert codes[:10] == [201] * 10 and codes[10] == 429


# --- alvo invisivel e o proprio conteudo ----------------------------------------------------


@pytest.mark.parametrize(
    "scenario",
    ["missing", "private_profile", "followers_not_following", "deleted", "hidden", "blocked"],
)
async def test_invisible_post_is_the_same_404_as_a_missing_one(client, scenario):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    visibility = "followers" if scenario == "followers_not_following" else "public"
    post_id = await post_of(client, ana, visibility=visibility)
    if scenario == "missing":
        post_id = str(uuid4())
    elif scenario == "private_profile":
        r = await client.patch("/me", json={"profile_visibility": "private"}, headers=auth(ana))
        assert r.status_code == 200
    elif scenario == "deleted":
        assert (await client.delete(f"/posts/{post_id}", headers=auth(ana))).status_code == 204
    elif scenario == "hidden":
        await set_post(post_id, hidden_at=func.now())
    elif scenario == "blocked":
        assert (await client.put(f"/blocks/{bia['id']}", headers=auth(ana))).status_code == 204
    r = await report(client, bia, "post", post_id)
    assert r.status_code == 404 and r.json() == POST_NOT_FOUND
    assert await report_rows() == []


@pytest.mark.parametrize(
    "scenario",
    [
        "missing",
        "private",
        "minor",
        "no_birth_date",
        "no_username",
        "blocked_by_target",
        "blocked_target",
    ],
)
async def test_unreachable_user_is_the_same_404_as_a_missing_one(client, scenario):
    bia = await make_user(client, "bia")
    if scenario in ("minor", "no_birth_date"):
        birth = MINOR if scenario == "minor" else None
        target = await make_user(client, "teen", birth_date=birth)
        # Perfil publico gravado direto (o PATCH recusa): prova que a regra do menor, e nao so
        # a privacidade, barra a denuncia.
        async with SessionLocal() as s:
            await s.execute(
                update(User)
                .where(User.id == UUID(target["id"]))
                .values(profile_visibility="public")
            )
            await s.commit()
    elif scenario == "no_username":
        target = await make_user(client, None)
    else:
        visibility = "private" if scenario == "private" else "public"
        target = await make_user(client, "alvo", visibility)
    target_id = str(uuid4()) if scenario == "missing" else target["id"]
    if scenario == "blocked_by_target":
        assert (await client.put(f"/blocks/{bia['id']}", headers=auth(target))).status_code == 204
    elif scenario == "blocked_target":
        assert (await client.put(f"/blocks/{target['id']}", headers=auth(bia))).status_code == 204
    r = await report(client, bia, "user", target_id)
    assert r.status_code == 404 and r.json() == PROFILE_NOT_FOUND
    assert await report_rows() == []


async def test_reporting_own_content_or_self_is_422(client):
    ana = await make_user(client, "ana", "public")
    post_id = await post_of(client, ana)
    comment_id = (await new_comment(client, ana, post_id))["id"]
    for target_type, target_id in (("post", post_id), ("comment", comment_id), ("user", ana["id"])):
        r = await report(client, ana, target_type, target_id)
        assert r.status_code == 422, (target_type, r.text)
    assert await report_rows() == []


async def test_own_hidden_post_is_visible_to_the_author_so_it_is_422(client):
    ana = await make_user(client, "ana", "public")
    post_id = await post_of(client, ana)
    await set_post(post_id, hidden_at=func.now())
    assert (await report(client, ana, "post", post_id)).status_code == 422
    # Proprio perfil privado: o autor ainda ve o proprio perfil e os posts (422, nao 404).
    r = await client.patch("/me", json={"profile_visibility": "private"}, headers=auth(ana))
    assert r.status_code == 200
    assert (await report(client, ana, "user", ana["id"])).status_code == 422


async def test_own_deleted_post_is_404_not_422(client):
    ana = await make_user(client, "ana", "public")
    post_id = await post_of(client, ana)
    assert (await client.delete(f"/posts/{post_id}", headers=auth(ana))).status_code == 204
    r = await report(client, ana, "post", post_id)
    assert r.status_code == 404 and r.json() == POST_NOT_FOUND


# --- ocultacao automatica -------------------------------------------------------------------


async def test_three_distinct_reporters_hide_post(client):
    ana = await make_user(client, "ana", "public")
    reporters = await people(client, 3)
    post_id = await post_of(client, ana)
    for who in reporters[:2]:
        assert (await report(client, who, "post", post_id)).status_code == 201
    assert await hidden_at(Post, post_id) is None
    assert (await report(client, reporters[2], "post", post_id)).status_code == 201
    assert await hidden_at(Post, post_id) is not None


async def test_three_reports_from_same_user_do_not_hide(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana)
    for reason in ("spam", "abuso", "outro"):
        assert (await report(client, bia, "post", post_id, reason)).status_code == 201
    assert await hidden_at(Post, post_id) is None
    assert len(await report_rows()) == 1


async def test_dismissed_reports_do_not_count(client):
    ana = await make_user(client, "ana", "public")
    reporters = await people(client, 3)
    post_id = await post_of(client, ana)
    for who in reporters[:2]:
        await report(client, who, "post", post_id)
    async with SessionLocal() as s:
        first = (await report_rows())[0]
        await service.resolve(s, first.id, "dismissed")
    assert (await report(client, reporters[2], "post", post_id)).status_code == 201
    assert await hidden_at(Post, post_id) is None


async def test_three_concurrent_reporters_hide_once_and_keep_every_report(client, slow_commit):
    ana = await make_user(client, "ana", "public")
    reporters = await people(client, 3)
    post_id = await post_of(client, ana)
    results = await asyncio.gather(*[report(client, who, "post", post_id) for who in reporters])
    assert [r.status_code for r in results] == [201] * 3, [r.text for r in results]
    assert len(await report_rows()) == 3
    assert await hidden_at(Post, post_id) is not None


async def test_hidden_at_is_set_once_and_not_moved_by_later_reports(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana)
    comment_id = (await new_comment(client, bia, post_id))["id"]
    reporters = await people(client, 4)
    for who in reporters[:3]:
        assert (await report(client, who, "comment", comment_id)).status_code == 201
    first = await hidden_at(Comment, comment_id)
    assert first is not None
    # O 4o denunciante ja nao ve o comentario: 404 e nada muda.
    r = await report(client, reporters[3], "comment", comment_id)
    assert r.status_code == 404 and r.json() == COMMENT_NOT_FOUND
    assert await hidden_at(Comment, comment_id) == first
    assert len(await report_rows()) == 3


async def test_reported_user_only_queues(client):
    ana = await make_user(client, "ana", "public")
    reporters = await people(client, 3)
    post_id = await post_of(client, ana)
    for who in reporters:
        assert (await report(client, who, "user", ana["id"])).status_code == 201
    assert len(await report_rows()) == 3
    assert await hidden_at(Post, post_id) is None
    r = await client.get("/profiles/ana", headers=auth(reporters[0]))
    assert r.status_code == 200


async def hide_by_reports(client, target_type: str, target_id: str) -> list[dict]:
    reporters = await people(client, 3)
    for who in reporters:
        assert (await report(client, who, target_type, target_id)).status_code == 201
    return reporters


async def test_hidden_post_is_em_analise_for_the_author_and_404_for_others(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    file_id = await upload(client, ana)
    post_id = await post_of(client, ana, attachment_file_ids=[file_id])
    assert (await link(client, bia, file_id)).status_code == 200
    reporters = await hide_by_reports(client, "post", post_id)

    own = await get_post(client, ana, post_id)
    assert own.status_code == 200 and own.json()["status"] == "em_analise"
    assert [p["id"] for p in (await profile_posts(client, ana, "ana")).json()["items"]] == [post_id]
    feed = await client.get("/feed", params={"tab": "following"}, headers=auth(ana))
    assert [p["id"] for p in feed.json()["items"]] == [post_id]
    assert (await link(client, ana, file_id)).status_code == 200

    for who in (bia, *reporters):
        r = await get_post(client, who, post_id)
        assert r.status_code == 404 and r.json() == POST_NOT_FOUND
        assert (await link(client, who, file_id)).status_code == 404
        assert (await profile_posts(client, who, "ana")).json()["items"] == []
        for tab in ("following", "for_you"):
            page = await client.get("/feed", params={"tab": tab}, headers=auth(who))
            assert post_id not in [p["id"] for p in page.json()["items"]]
        assert (
            await client.get(f"/posts/{post_id}/comments", headers=auth(who))
        ).status_code == 404
        r = await client.post(f"/posts/{post_id}/comments", json={"body": "oi"}, headers=auth(who))
        assert r.status_code == 404
        assert (await client.put(f"/posts/{post_id}/support", headers=auth(who))).status_code == 404


async def test_hidden_comment_vanishes_for_others_and_is_em_analise_for_its_author(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana)
    lone = (await new_comment(client, bia, post_id, "sozinho"))["id"]
    top = (await new_comment(client, bia, post_id, "com resposta"))["id"]
    reply = (await new_comment(client, ana, post_id, "resposta", parent_id=top))["id"]
    await hide_by_reports(client, "comment", lone)
    await hide_by_reports(client, "comment", top)

    mine = {c["id"]: c for c in await items(client, bia, post_id)}
    assert mine[lone]["status"] == "em_analise" and mine[lone]["body"] == "sozinho"
    assert mine[top]["status"] == "em_analise"
    others = await items(client, ana, post_id)
    # Sem respostas some; com respostas vira o "removido" da Task 10, e a resposta continua.
    assert [c["id"] for c in others] == [top]
    assert others[0]["status"] == "removido" and others[0]["body"] is None
    assert [r["id"] for r in others[0]["replies"]] == [reply]


async def test_restore_brings_the_post_back_and_old_reports_do_not_rehide(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana)
    await hide_by_reports(client, "post", post_id)
    assert (await get_post(client, bia, post_id)).status_code == 404
    async with SessionLocal() as s:
        await service.set_hidden(s, "post", UUID(post_id), hidden=False)
    seen = await get_post(client, bia, post_id)
    assert seen.status_code == 200 and seen.json()["status"] == "visible"
    assert {r.status for r in await report_rows()} == {"dismissed"}
    # Uma denuncia nova nao reoculta somando as antigas.
    assert (await report(client, bia, "post", post_id)).status_code == 201
    assert await hidden_at(Post, post_id) is None


async def test_restore_comment(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana)
    comment_id = (await new_comment(client, bia, post_id))["id"]
    await hide_by_reports(client, "comment", comment_id)
    async with SessionLocal() as s:
        await service.set_hidden(s, "comment", UUID(comment_id), hidden=False)
    assert [c["status"] for c in await items(client, ana, post_id)] == ["visible"]


async def test_operator_can_hide_without_reports(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana)
    async with SessionLocal() as s:
        await service.set_hidden(s, "post", UUID(post_id), hidden=True)
    assert (await get_post(client, bia, post_id)).status_code == 404


async def test_set_hidden_never_revives_deleted_content_and_rejects_missing(client):
    ana = await make_user(client, "ana", "public")
    post_id = await post_of(client, ana)
    comment_id = (await new_comment(client, ana, post_id))["id"]
    assert (await client.delete(f"/posts/{post_id}", headers=auth(ana))).status_code == 204
    await set_comment(comment_id, deleted_at=func.now())
    async with SessionLocal() as s:
        for target_type, target_id in (
            ("post", post_id),
            ("comment", comment_id),
            ("post", str(uuid4())),
        ):
            for hidden in (True, False):
                with pytest.raises(service.ModerationError):
                    await service.set_hidden(s, target_type, UUID(target_id), hidden=hidden)
        with pytest.raises(service.ModerationError):
            await service.set_hidden(s, "user", UUID(ana["id"]), hidden=True)
    async with SessionLocal() as s:
        post = await s.get(Post, UUID(post_id))
        assert post.deleted_at is not None and post.hidden_at is None


async def test_resolve_accepts_only_valid_statuses_and_does_not_touch_content(client):
    ana = await make_user(client, "ana", "public")
    post_id = await post_of(client, ana)
    reporters = await people(client, 3)
    await hide_by_reports(client, "post", post_id)
    rows = await report_rows()
    async with SessionLocal() as s:
        for bad in ("open", "aberta", ""):
            with pytest.raises(service.ModerationError):
                await service.resolve(s, rows[0].id, bad)
        with pytest.raises(service.ModerationError):
            await service.resolve(s, uuid4(), "dismissed")
        await service.resolve(s, rows[0].id, "actioned")
    assert (await report_rows())[0].status == "actioned"
    assert await hidden_at(Post, post_id) is not None
    assert reporters  # os 3 extras nao denunciaram: so a fila do post conta


# --- denuncias nao sao legiveis -------------------------------------------------------------


async def test_reports_are_not_readable_by_any_route(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana)
    assert (await report(client, bia, "post", post_id)).status_code == 201
    report_id = (await report_rows())[0].id
    assert (await client.get("/reports", headers=auth(bia))).status_code in (404, 405)
    assert (await client.get(f"/reports/{report_id}", headers=auth(bia))).status_code in (404, 405)
    assert (await client.delete(f"/reports/{report_id}", headers=auth(bia))).status_code in (
        404,
        405,
    )
    # Nenhum campo de "foi denunciado" nas leituras.
    for who in (ana, bia):
        assert "report" not in (await get_post(client, who, post_id)).text
        assert "report" not in (await client.get("/me", headers=auth(who))).text


# --- script do operador ---------------------------------------------------------------------


async def run_script(argv: list[str]) -> int:
    # O script abre o proprio loop (asyncio.run) e o proprio engine: roda numa thread, apontando
    # para o banco de testes (DATABASE_URL do conftest), nunca para o de desenvolvimento.
    return await asyncio.to_thread(reports_script.main, argv)


async def test_script_list_shows_the_queue(client, capsys):
    ana = await make_user(client, "ana", "public")
    post_id = await post_of(client, ana, body="Linha um\nlinha\x1b[31m dois " + "x" * 200)
    comment_id = (await new_comment(client, ana, post_id, "Comentario curto"))["id"]
    reporters = await people(client, 2)
    for who in reporters:
        await report(client, who, "post", post_id, "spam")
    await report(client, reporters[0], "comment", comment_id, "abuso")
    await report(client, reporters[1], "user", ana["id"], "outro")
    capsys.readouterr()

    assert await run_script(["list"]) == 0
    out = capsys.readouterr().out
    lines = [line for line in out.splitlines() if line.strip()]
    by_target = {}
    for line in lines:
        for tid in (post_id, comment_id, ana["id"]):
            if tid in line:
                by_target.setdefault(tid, []).append(line)
    assert len(by_target[post_id]) == 2 and len(by_target[comment_id]) == 1
    post_line = by_target[post_id][0]
    assert "post" in post_line and "spam" in post_line and "2 denunciante" in post_line
    assert "open" in post_line
    assert "Linha um linha [31m dois" in post_line  # quebra e ESC viram espaco
    assert "\x1b" not in out
    snippet = post_line.split("Linha um", 1)[1]
    assert len("Linha um" + snippet) <= 80
    assert "Comentario curto" in by_target[comment_id][0] and "abuso" in by_target[comment_id][0]
    assert "@ana" in by_target[ana["id"]][0] and "1 denunciante" in by_target[ana["id"]][0]


async def test_script_list_open_filters_resolved(client, capsys):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana)
    comment_id = (await new_comment(client, ana, post_id))["id"]
    await report(client, bia, "post", post_id)
    await report(client, bia, "comment", comment_id)
    rows = await report_rows()
    async with SessionLocal() as s:
        await service.resolve(s, rows[0].id, "dismissed")
    capsys.readouterr()
    assert await run_script(["list", "--open"]) == 0
    out = capsys.readouterr().out
    assert comment_id in out and post_id not in out
    assert await run_script(["list"]) == 0
    out = capsys.readouterr().out
    assert comment_id in out and post_id in out and "dismissed" in out


async def test_script_hide_restore_and_dismiss_change_the_state(client, capsys):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana)
    comment_id = (await new_comment(client, ana, post_id))["id"]
    await report(client, bia, "comment", comment_id)

    assert await run_script(["hide", "post", post_id]) == 0
    assert await hidden_at(Post, post_id) is not None
    assert (await get_post(client, bia, post_id)).status_code == 404
    assert await run_script(["restore", "post", post_id]) == 0
    assert await hidden_at(Post, post_id) is None
    assert (await get_post(client, bia, post_id)).status_code == 200

    report_id = str((await report_rows())[0].id)
    assert await run_script(["dismiss", report_id]) == 0
    assert (await report_rows())[0].status == "dismissed"
    assert await hidden_at(Comment, comment_id) is None

    capsys.readouterr()
    # Alvo apagado ou inexistente, denuncia inexistente: mensagem e codigo 1, nada muda.
    assert (await client.delete(f"/posts/{post_id}", headers=auth(ana))).status_code == 204
    for argv in (
        ["restore", "post", post_id],
        ["hide", "comment", str(uuid4())],
        ["dismiss", str(uuid4())],
    ):
        assert await run_script(argv) == 1
        assert capsys.readouterr().err.strip() != ""
    async with SessionLocal() as s:
        post = await s.get(Post, UUID(post_id))
        assert post.deleted_at is not None and post.hidden_at is None


async def test_script_rejects_bad_arguments(client, capsys):
    for argv in (["hide", "user", str(uuid4())], ["hide", "post", "nao-e-uuid"], ["nada"]):
        code = await run_script(argv)
        assert code != 0


# --- alvo ja revisado pelo operador ---------------------------------------------------------


async def test_unreviewed_target_still_hides_at_three(client):
    ana = await make_user(client, "ana", "public")
    post_id = await post_of(client, ana)
    other_id = await post_of(client, ana)
    # Revisao de OUTRO alvo nao conta para este.
    await hide_by_reports(client, "post", other_id)
    async with SessionLocal() as s:
        await service.set_hidden(s, "post", UUID(other_id), hidden=False)
    await hide_by_reports(client, "post", post_id)
    assert await hidden_at(Post, post_id) is not None


async def assert_new_reports_do_not_hide(client, model, target_type: str, target_id: str):
    newcomers = await people(client, 3)
    for who in newcomers:
        r = await report(client, who, target_type, target_id)
        assert r.status_code == 201 and r.json() == RECEIVED
    assert await hidden_at(model, target_id) is None
    fresh = {str(r.reporter_id): r.status for r in await report_rows()}
    assert [fresh[w["id"]] for w in newcomers] == ["open"] * 3  # ficam na fila do operador


async def test_restored_target_is_not_auto_hidden_again(client):
    ana = await make_user(client, "ana", "public")
    post_id = await post_of(client, ana)
    await hide_by_reports(client, "post", post_id)
    assert await hidden_at(Post, post_id) is not None
    async with SessionLocal() as s:
        await service.set_hidden(s, "post", UUID(post_id), hidden=False)
    await assert_new_reports_do_not_hide(client, Post, "post", post_id)


async def test_restored_comment_is_not_auto_hidden_again(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana)
    comment_id = (await new_comment(client, bia, post_id))["id"]
    await hide_by_reports(client, "comment", comment_id)
    async with SessionLocal() as s:
        await service.set_hidden(s, "comment", UUID(comment_id), hidden=False)
    await assert_new_reports_do_not_hide(client, Comment, "comment", comment_id)


async def test_operator_hide_then_restore_marks_target_as_reviewed(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana)
    await report(client, bia, "post", post_id)
    assert await run_script(["hide", "post", post_id]) == 0
    assert await run_script(["restore", "post", post_id]) == 0
    await assert_new_reports_do_not_hide(client, Post, "post", post_id)


async def test_dismissed_report_marks_target_as_reviewed(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = await post_of(client, ana)
    await report(client, bia, "post", post_id)
    report_id = str((await report_rows())[0].id)
    assert await run_script(["dismiss", report_id]) == 0
    await assert_new_reports_do_not_hide(client, Post, "post", post_id)


async def test_restore_racing_the_third_report_never_leaves_it_hidden(client, slow_commit):
    """O restore e a denuncia travam a MESMA linha do alvo: em qualquer ordem, quem chega
    depois ve o resultado do outro, e o alvo restaurado termina visivel."""
    ana = await make_user(client, "ana", "public")
    post_id = await post_of(client, ana)
    reporters = await people(client, 3)
    for who in reporters[:2]:
        assert (await report(client, who, "post", post_id)).status_code == 201

    async def restore():
        async with SessionLocal() as s:
            await service.set_hidden(s, "post", UUID(post_id), hidden=False)

    results = await asyncio.gather(report(client, reporters[2], "post", post_id), restore())
    assert results[0].status_code == 201
    assert await hidden_at(Post, post_id) is None
