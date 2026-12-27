"""Inventario de rotas: nenhuma fica sem classificacao, sem token e sem dono."""

import re
from dataclasses import dataclass
from typing import Any
from uuid import uuid4

import pytest

from estudos.core.security import create_file_token
from estudos.main import create_app
from tests.ai_routes import AI_ROUTES
from tests.channel_routes import CHANNEL_ROUTES
from tests.comment_routes import COMMENT_ROUTES
from tests.community_routes import COMMUNITY_ROUTES
from tests.conftest import auth
from tests.imagens import make_png
from tests.message_routes import MESSAGE_ROUTES
from tests.post_routes import POST_ROUTES
from tests.route_inventory import CLASSIFIED
from tests.test_communities import created
from tests.test_follows import make_user
from tests.test_posts_create import upload

PUBLIC = {
    ("GET", "/health"),
    ("POST", "/auth/register"),
    ("POST", "/auth/login"),
    ("POST", "/auth/refresh"),
    ("POST", "/auth/logout"),  # o refresh token no corpo e a credencial
    ("GET", "/files/{file_id}/content"),  # o token vai na URL
}
NON_PUBLIC = sorted(key for key, access in CLASSIFIED.items() if access != "public")
OWNER = sorted(key for key, access in CLASSIFIED.items() if access == "owner")


def _fill(path: str) -> str:
    """Caminho com ids inexistentes (e um codigo de reacao valido)."""
    path = path.replace("{code}", "like").replace("{username}", "ninguem")
    return re.sub(r"{\w+}", lambda _: str(uuid4()), path)


def test_every_route_is_classified():
    paths = create_app().openapi()["paths"]
    registered = {(method.upper(), path) for path, ops in paths.items() for method in ops}
    assert registered - set(CLASSIFIED) == set(), "rota sem classificacao"
    assert set(CLASSIFIED) - registered == set(), "classificacao de rota que nao existe"


def test_public_routes_are_the_expected_ones():
    assert {key for key, access in CLASSIFIED.items() if access == "public"} == PUBLIC


def test_audience_routes_are_exactly_the_ones_in_the_matrices():
    matrices = [*POST_ROUTES, *COMMENT_ROUTES, *COMMUNITY_ROUTES, *CHANNEL_ROUTES, *MESSAGE_ROUTES]
    in_matrix = {(m, path.replace("{attachment_id}", "{file_id}")) for m, path, _ in matrices}
    in_matrix |= {(route.method, route.path) for route in AI_ROUTES}
    assert {key for key, access in CLASSIFIED.items() if access == "audience"} == in_matrix


@pytest.mark.parametrize(("method", "path"), NON_PUBLIC, ids=" ".join)
async def test_non_public_routes_require_token(client, method, path):
    r = await client.request(method, _fill(path))
    assert r.status_code == 401, f"{method} {path}: {r.status_code} {r.text}"


async def test_file_content_never_answers_without_a_valid_token_for_the_file(client):
    ana = await make_user(client, "ana")
    file_id = await upload(client, ana)
    other_id = await upload(client, ana)
    link = (await client.get(f"/files/{file_id}/link", headers=auth(ana))).json()["path"]
    assert (await client.get(link)).status_code == 200  # controle

    url = f"/files/{file_id}/content"
    for params in (
        None,
        {"token": ""},
        {"token": "invalido"},
        {"token": create_file_token(file_id, minutes=-1)},
        {"token": create_file_token(other_id, minutes=5)},
        {"token": ana["access_token"]},
    ):
        r = await client.get(url, params=params)
        assert r.status_code == 401, f"{params}: {r.status_code}"
    # O cabecalho de login nao substitui o token da URL.
    assert (await client.get(url, headers=auth(ana))).status_code == 401


# --- recursos com dono ---------------------------------------------------------------------


@dataclass(frozen=True)
class Owned:
    """Como chamar uma rota `owner`: qual recurso vai no caminho e quem e o dono legitimo."""

    resource: str
    body: dict[str, Any] | None = None
    owner: str = "ana"


OWNER_CALLS: dict[tuple[str, str], Owned] = {
    ("GET", "/subjects/{subject_id}/topics"): Owned("subject"),
    ("POST", "/subjects/{subject_id}/topics"): Owned("subject", {"name": "Intruso"}),
    ("PUT", "/enrollments/{subject_id}"): Owned("subject", {"daily_minutes": 90}),
    ("GET", "/learn/subjects/{subject_id}/overview"): Owned("subject"),
    ("GET", "/learn/subjects/{subject_id}/questions"): Owned("subject"),
    ("GET", "/learn/subjects/{subject_id}/attempts"): Owned("subject"),
    ("GET", "/questions/{question_id}"): Owned("question"),
    ("GET", "/questions/{question_id}/solution"): Owned("question"),
    ("PUT", "/questions/{question_id}/saved"): Owned("question"),
    ("DELETE", "/questions/{question_id}/saved"): Owned("question"),
    ("POST", "/mistakes/{mistake_id}/confirm"): Owned("mistake", {"note": "Intruso"}),
    ("DELETE", "/files/{file_id}"): Owned("file"),
    ("DELETE", "/materials/{material_id}"): Owned("material"),
    ("DELETE", "/flashcards/{card_id}"): Owned("flashcard"),
    ("PATCH", "/exams/{exam_id}"): Owned("exam", {"title": "Intruso"}),
    ("DELETE", "/exams/{exam_id}"): Owned("exam"),
    # Responder e do convidado; revogar, de quem convidou.
    ("PUT", "/invitations/{invitation_id}"): Owned("invitation", {"accept": True}, owner="caio"),
    ("DELETE", "/invitations/{invitation_id}"): Owned("invitation"),
}


async def _ok(client, who, method, path, body=None) -> Any:
    r = await client.request(method, path, json=body, headers=auth(who))
    assert r.is_success, f"{method} {path}: {r.status_code} {r.text}"
    return r.json() if r.content else None


@pytest.fixture
async def world(client):
    """Um recurso de cada tipo da Ana, mais a Bia (intrusa) e o Caio (convidado)."""
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    caio = await make_user(client, "caio")

    async def post(path, body):
        return await _ok(client, ana, "POST", path, body)

    subject = (await post("/subjects", {"name": "Materia da Ana"}))["id"]
    topic = (await post(f"/subjects/{subject}/topics", {"name": "Assunto da Ana"}))["id"]
    question = (
        await post(
            "/questions",
            {
                "topic_id": topic,
                "statement": "Questao da Ana",
                "choices": ["certa", "errada"],
                "correct_answer": "certa",
                "short_solution": "Porque sim",
            },
        )
    )["id"]
    await _ok(client, ana, "PUT", f"/questions/{question}/saved")
    attempt = await post("/attempts", {"question_id": question, "answer": "errada"})
    await _ok(client, ana, "PUT", f"/enrollments/{subject}", {"daily_minutes": 20})
    material = await post(
        "/materials", {"subject_id": subject, "kind": "note", "title": "Nota", "body": "Texto"}
    )
    card = await post("/flashcards", {"subject_id": subject, "front": "F", "back": "V"})
    exam = await post("/exams", {"subject_id": subject, "title": "P1", "exam_date": "2027-06-01"})
    file_id = await upload(client, ana, make_png())
    community = await created(client, ana, visibility="private")
    invitation = await post(f"/communities/{community['id']}/invitations", {"username": "caio"})

    ids = {
        "subject": subject,
        "topic": topic,
        "question": question,
        "mistake": attempt["mistake_id"],
        "file": file_id,
        "material": material["id"],
        "flashcard": card["id"],
        "exam": exam["id"],
        "invitation": invitation["id"],
    }
    return {"ana": ana, "bia": bia, "caio": caio, "ids": ids}


async def _snapshot(client, world) -> dict[str, Any]:
    """Tudo o que as rotas `owner` poderiam ter mudado, lido pelos donos."""
    ana, caio, ids = world["ana"], world["caio"], world["ids"]
    paths = [
        "/materials",
        "/flashcards",
        "/exams",
        "/mistakes",
        "/enrollments",
        "/subjects",
        f"/subjects/{ids['subject']}/topics",
        f"/learn/subjects/{ids['subject']}/questions?scope=saved",
        f"/learn/subjects/{ids['subject']}/attempts",
    ]
    state = {path: await _ok(client, ana, "GET", path) for path in paths}
    state["convites"] = await _ok(client, caio, "GET", "/invitations")
    r = await client.get(f"/files/{ids['file']}/link", headers=auth(ana))
    state["arquivo"] = r.status_code
    return state


def test_every_owner_route_has_a_call():
    assert set(OWNER_CALLS) == set(OWNER)


@pytest.mark.parametrize(("method", "path"), OWNER, ids=" ".join)
async def test_owner_routes_hide_other_users(client, world, method, path):
    call = OWNER_CALLS[(method, path)]
    target = re.sub(r"{\w+}", world["ids"][call.resource], path)
    missing = re.sub(r"{\w+}", str(uuid4()), path)
    before = await _snapshot(client, world)

    headers = auth(world["bia"])
    theirs = await client.request(method, target, json=call.body, headers=headers)
    nothing = await client.request(method, missing, json=call.body, headers=headers)

    assert theirs.status_code == 404, f"{theirs.status_code} {theirs.text}"
    assert (nothing.status_code, nothing.json()) == (404, theirs.json())
    assert await _snapshot(client, world) == before

    await _ok(client, world[call.owner], method, target, call.body)  # controle positivo


# Rotas `self` que recebem o id de um recurso alheio no corpo ou na query.
REFERENCES: list[tuple[str, str, str, dict[str, Any] | None]] = [
    ("GET", "/questions?topic_id={id}", "topic", None),
    ("GET", "/today?subject_id={id}", "subject", None),
    ("GET", "/files/{id}/link", "file", None),
    ("POST", "/attempts", "question", {"question_id": "{id}", "answer": "certa"}),
    (
        "POST",
        "/questions",
        "topic",
        {
            "topic_id": "{id}",
            "statement": "Intrusa",
            "choices": ["a", "b"],
            "correct_answer": "a",
            "short_solution": "x",
        },
    ),
    (
        "POST",
        "/materials",
        "subject",
        {"subject_id": "{id}", "kind": "note", "title": "Intruso", "body": "x"},
    ),
    ("POST", "/flashcards", "subject", {"subject_id": "{id}", "front": "a", "back": "b"}),
    (
        "POST",
        "/exams",
        "subject",
        {"subject_id": "{id}", "title": "Intrusa", "exam_date": "2027-06-01"},
    ),
]


@pytest.mark.parametrize(
    ("method", "path", "resource", "body"), REFERENCES, ids=[f"{m} {p}" for m, p, *_ in REFERENCES]
)
async def test_references_to_other_users_are_hidden(client, world, method, path, resource, body):
    before = await _snapshot(client, world)

    async def call(value: str):
        payload = {k: value if v == "{id}" else v for k, v in body.items()} if body else None
        url = path.replace("{id}", value)
        return await client.request(method, url, json=payload, headers=auth(world["bia"]))

    theirs = await call(world["ids"][resource])
    nothing = await call(str(uuid4()))

    assert theirs.status_code == 404, f"{theirs.status_code} {theirs.text}"
    assert (nothing.status_code, nothing.json()) == (404, theirs.json())
    assert await _snapshot(client, world) == before
