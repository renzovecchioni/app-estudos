"""A escrita ja esta commitada quando a resposta comeca a ser enviada (Fase 4, Task 21).

Com `Depends(get_session)` no escopo padrao (`"request"`), o codigo depois do `yield` (o
`commit`) rodava DEPOIS de a resposta sair: o cliente relia logo depois do 2xx e via o estado
antigo. `httpx.ASGITransport` so devolve a resposta quando o app termina, entao NAO prova a ordem.
Aqui o app e chamado direto (interface ASGI) e, na mensagem `http.response.start`, o proprio
`send` consulta o banco por OUTRA conexao: se a linha ainda nao esta la, o commit veio tarde.
"""

import asyncio
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from uuid import UUID

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select

from estudos.core.db import SessionLocal
from estudos.core.deps import SessionDep
from estudos.main import create_app
from estudos.modules.attempts.models import Attempt
from estudos.modules.exams.models import Exam
from estudos.modules.profiles.models import Block, Follow
from estudos.modules.social.models import Comment, Post
from estudos.modules.subjects.models import Enrollment, Subject
from estudos.modules.users.models import User
from tests import imagens as im
from tests.conftest import auth
from tests.test_comments import comment, post_of
from tests.test_files import _upload
from tests.test_follows import make_user

Check = Callable[[], Awaitable[bool]]


@dataclass
class Observed:
    status: int | None = None
    at_start: bool | None = None  # resultado do `check` no instante de `http.response.start`
    error: Exception | None = None
    body: bytes = b""
    starts: list[int] = field(default_factory=list)


async def call_asgi(
    app,
    method: str,
    path: str,
    headers: dict[str, str] | None = None,
    payload=None,
    check: Check | None = None,
) -> Observed:
    """Chama o app pela interface ASGI e executa `check` quando a resposta COMECA a ser enviada."""
    body = b""
    raw_headers = {k.lower(): v for k, v in (headers or {}).items()}
    if payload is not None:
        body = json.dumps(payload).encode()
        raw_headers["content-type"] = "application/json"
    raw_headers["content-length"] = str(len(body))
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "root_path": "",
        "query_string": b"",
        "headers": [(k.encode(), v.encode()) for k, v in raw_headers.items()],
        "client": ("127.0.0.1", 50000),
        "server": ("test", 80),
    }
    seen = Observed()
    delivered = False
    never = asyncio.Event()

    async def receive():
        nonlocal delivered
        if not delivered:
            delivered = True
            return {"type": "http.request", "body": body, "more_body": False}
        await never.wait()  # o servidor so avisa a desconexao depois; aqui nao ha cliente real

    async def send(message):
        if message["type"] == "http.response.start":
            seen.status = message["status"]
            seen.starts.append(message["status"])
            if check is not None:
                seen.at_start = await check()
        elif message["type"] == "http.response.body":
            seen.body += message.get("body", b"")

    try:
        await app(scope, receive, send)
    except Exception as exc:  # erro nao tratado: o ServerErrorMiddleware responde 500 e repropaga
        seen.error = exc
    return seen


# --- escritas que dependiam do commit do `get_session` ---------------------------------------


@dataclass
class Case:
    method: str
    path: str
    headers: dict[str, str]
    payload: dict | None
    visible: Check  # a escrita esta no banco (lido por OUTRA sessao)
    expected_status: int = 200


async def _exists(model, *where) -> bool:
    async with SessionLocal() as s:
        return (await s.scalar(select(func.count()).select_from(model).where(*where))) > 0


async def case_follow(client) -> Case:
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    return Case(
        "PUT",
        "/profiles/bia/follow",
        auth(ana),
        None,
        lambda: _exists(
            Follow, Follow.follower_id == UUID(ana["id"]), Follow.followee_id == UUID(bia["id"])
        ),
    )


async def case_block(client) -> Case:
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    return Case(
        "PUT",
        f"/blocks/{bia['id']}",
        auth(ana),
        None,
        lambda: _exists(Block, Block.blocker_id == UUID(ana["id"])),
        expected_status=204,
    )


async def case_accept_request(client) -> Case:
    ana = await make_user(client, "ana", "followers")
    bia = await make_user(client, "bia", "public")
    r = await client.put("/profiles/ana/follow", headers=auth(bia))
    assert r.status_code == 200 and r.json() == {"status": "pending"}, r.text

    async def accepted() -> bool:
        return await _exists(
            Follow, Follow.follower_id == UUID(bia["id"]), Follow.status == "accepted"
        )

    return Case(
        "POST", f"/follow-requests/{bia['id']}/accept", auth(ana), None, accepted,
        expected_status=204,
    )  # fmt: skip


async def case_mark_comment(client) -> Case:
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    post_id = await post_of(client, ana, kind="doubt")
    created = (await comment(client, bia, post_id)).json()
    return Case(
        "PUT",
        f"/comments/{created['id']}/mark",
        auth(ana),
        {"mark": "helpful"},
        lambda: _exists(Comment, Comment.id == UUID(created["id"]), Comment.mark == "helpful"),
    )


async def case_patch_me(client) -> Case:
    ana = await make_user(client, "ana", "public")
    return Case(
        "PATCH",
        "/me",
        auth(ana),
        {"display_name": "Nome Novo"},
        lambda: _exists(User, User.id == UUID(ana["id"]), User.display_name == "Nome Novo"),
    )


async def case_avatar(client) -> Case:
    ana = await make_user(client, "ana", "public")
    r = await _upload(client, ana, im.make_png(), "a.png", "image/png")
    assert r.status_code == 201, r.text
    file_id = r.json()["id"]
    return Case(
        "PUT",
        "/me/avatar",
        auth(ana),
        {"file_id": file_id},
        lambda: _exists(User, User.id == UUID(ana["id"]), User.avatar_file_id == UUID(file_id)),
    )


async def case_attempt(client, catalog) -> Case:
    ana = await make_user(client, "ana", "public")
    return Case(
        "POST",
        "/attempts",
        auth(ana),
        {"question_id": catalog["question_ids"][0], "answer": "B", "hint_used": False},
        lambda: _exists(Attempt, Attempt.user_id == UUID(ana["id"])),
        expected_status=201,
    )


async def case_enroll(client, catalog) -> Case:
    ana = await make_user(client, "ana", "public")
    return Case(
        "PUT",
        f"/enrollments/{catalog['subject_id']}",
        auth(ana),
        {"daily_minutes": 35},
        lambda: _exists(Enrollment, Enrollment.user_id == UUID(ana["id"])),
    )


async def case_create_post(client) -> Case:
    ana = await make_user(client, "ana", "public")
    return Case(
        "POST",
        "/posts",
        auth(ana),
        {"kind": "text", "body": "Resolvi a lista de hoje", "visibility": "public"},
        lambda: _exists(Post, Post.author_id == UUID(ana["id"])),
        expected_status=201,
    )


async def case_create_exam(client, catalog) -> Case:
    ana = await make_user(client, "ana", "public")
    return Case(
        "POST",
        "/exams",
        auth(ana),
        {"subject_id": catalog["subject_id"], "title": "P1", "exam_date": "2030-01-01"},
        lambda: _exists(Exam, Exam.user_id == UUID(ana["id"])),
        expected_status=201,
    )


async def case_create_subject(client) -> Case:
    ana = await make_user(client, "ana", "public")
    return Case(
        "POST",
        "/subjects",
        auth(ana),
        {"name": "Minha materia"},
        lambda: _exists(Subject, Subject.name == "Minha materia"),
        expected_status=201,
    )


CASES = {
    "follow": case_follow,
    "block": case_block,
    "accept-request": case_accept_request,
    "mark-comment": case_mark_comment,
    "patch-me": case_patch_me,
    "avatar": case_avatar,
    "attempt": case_attempt,
    "enroll": case_enroll,
    "create-post": case_create_post,
    "create-exam": case_create_exam,
    "create-subject": case_create_subject,
}


@pytest.mark.parametrize("name", list(CASES))
async def test_write_is_committed_when_the_response_starts(client, catalog, name):
    builder = CASES[name]
    params = builder.__code__.co_varnames[: builder.__code__.co_argcount]
    case = await (builder(client, catalog) if "catalog" in params else builder(client))
    assert not await case.visible(), "o estado inicial ja tinha a escrita (teste mal montado)"

    seen = await call_asgi(
        create_app(), case.method, case.path, case.headers, case.payload, check=case.visible
    )

    assert seen.error is None, seen.error
    assert seen.status == case.expected_status, seen.body
    assert seen.at_start is True, "a resposta comecou a sair antes do commit da escrita"
    assert await case.visible()


# --- rollback: erro depois de escrever nao grava ---------------------------------------------


def _app_with_failing_routes():
    app = create_app()

    async def write_then(session, kind: str):
        session.add(Subject(name=f"fantasma-{kind}", owner_id=None))
        await session.flush()  # a linha existe na transacao, ainda nao no banco

    @app.post("/_teste/ok")
    async def ok(session: SessionDep):
        await write_then(session, "ok")
        return {"ok": True}

    @app.post("/_teste/http-4xx")
    async def http_4xx(session: SessionDep):
        await write_then(session, "http-4xx")
        raise HTTPException(409, "conflito de teste")

    @app.post("/_teste/crash-5xx")
    async def crash_5xx(session: SessionDep):
        await write_then(session, "crash-5xx")
        raise RuntimeError("falha de teste")

    return app


def _ghost(kind: str) -> Check:
    return lambda: _exists(Subject, Subject.name == f"fantasma-{kind}")


async def test_control_a_successful_route_is_committed_at_response_start(client):
    seen = await call_asgi(_app_with_failing_routes(), "POST", "/_teste/ok", check=_ghost("ok"))
    assert seen.error is None and seen.status == 200
    assert seen.at_start is True


@pytest.mark.parametrize(
    ("kind", "status", "raises"),
    [("http-4xx", 409, False), ("crash-5xx", 500, True)],
)
async def test_error_after_a_write_rolls_back(client, kind, status, raises):
    seen = await call_asgi(
        _app_with_failing_routes(), "POST", f"/_teste/{kind}", check=_ghost(kind)
    )
    assert seen.status == status
    assert isinstance(seen.error, RuntimeError) is raises
    assert seen.at_start is False, "a linha de uma requisicao que falhou apareceu no banco"
    assert not await _ghost(kind)()
