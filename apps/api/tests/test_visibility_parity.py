"""Paridade entre a regra pura (`can_view_post`) e o predicado SQL (`visible_posts`).

Toda leitura de post passa pelo SQL; a regra pura e a especificacao. Aqui as duas sao comparadas
no produto cartesiano COMPLETO das dimensoes (nada de amostra), gravado no banco.
"""

import itertools
from datetime import UTC, date, datetime
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, insert, select, update

from estudos.core.db import SessionLocal
from estudos.modules.moderation.models import Report
from estudos.modules.profiles.models import Block, Follow
from estudos.modules.profiles.policy import can_participate, can_view_post, effective_audience
from estudos.modules.social.models import Post
from estudos.modules.social.visibility import visible_posts
from estudos.modules.users.models import User
from tests.conftest import auth
from tests.post_routes import OWN_SUBJECT, POST_ROUTES, route_id
from tests.test_follows import make_user
from tests.test_posts_create import publish, upload

POST_VISIBILITIES = ("public", "followers")
PROFILE_VISIBILITIES = ("public", "followers", "private")
# O tipo do autor nao entra na regra pura: a dimensao existe para provar que o SQL tambem ignora.
AUTHOR_KINDS = ("adult", "adult_without_username", "minor_without_birth_date")
RELATIONS = ("none", "pending", "accepted")
FLAGS = (False, True)
WHEN = datetime(2026, 12, 1, tzinfo=UTC)


# O visitante: participa (adulto com username) ou nao (menor restrito, adulto sem username).
# Gravados direto no banco, com vinculos que o PATCH /me desfaria: dado inconsistente de
# proposito, para provar que a regra (e nao so a escrita) protege.
VIEWER_KINDS = ("adult", "minor", "adult_without_username")


def _user_row(kind: str, profile_visibility: str) -> dict:
    uid = uuid4()
    birth = {"minor_without_birth_date": None, "minor": date(2015, 1, 1)}.get(
        kind, date(2000, 1, 1)
    )
    return {
        "id": uid,
        "email": f"{uid.hex}@example.com",
        "password_hash": "x",
        "username": None if kind == "adult_without_username" else f"u{uid.hex[:20]}",
        "birth_date": birth,
        "profile_visibility": profile_visibility,
    }


async def test_pure_and_sql_agree_on_every_combination():
    users, posts, follows, blocks = [], [], [], []
    authors = []  # (id, kind, profile_visibility)
    for kind, profile in itertools.product(AUTHOR_KINDS, PROFILE_VISIBILITIES):
        row = _user_row(kind, profile)
        users.append(row)
        authors.append((row["id"], kind, profile))
    # Um post por (visao, oculto, apagado) de cada autor.
    post_info = {}  # id -> (author_id, visibility, hidden, deleted)
    for author_id, _, _ in authors:
        for visibility, hidden, deleted in itertools.product(POST_VISIBILITIES, FLAGS, FLAGS):
            pid = uuid4()
            posts.append(
                {
                    "id": pid,
                    "author_id": author_id,
                    "kind": "text",
                    "body": "x",
                    "visibility": visibility,
                    "hidden_at": WHEN if hidden else None,
                    "deleted_at": WHEN if deleted else None,
                }
            )
            post_info[pid] = (author_id, visibility, hidden, deleted)
    # Cada visitante tem o MESMO vinculo com todos os autores. O banco aceita seguir e bloquear
    # ao mesmo tempo (o service desfaz o seguimento, mas o SQL nao pode depender disso).
    viewers = {}  # id -> (tipo, relation, blocks_author, blocked_by_author, participa)
    for viewer_kind, relation, v_blocks, a_blocks in itertools.product(
        VIEWER_KINDS, RELATIONS, FLAGS, FLAGS
    ):
        row = _user_row(viewer_kind, "public")
        users.append(row)
        participates = can_participate(row["birth_date"], row["username"])
        viewers[row["id"]] = (viewer_kind, relation, v_blocks, a_blocks, participates)
        for author_id, _, _ in authors:
            if relation != "none":
                follows.append(
                    {"follower_id": row["id"], "followee_id": author_id, "status": relation}
                )
            if v_blocks:
                blocks.append({"blocker_id": row["id"], "blocked_id": author_id})
            if a_blocks:
                blocks.append({"blocker_id": author_id, "blocked_id": row["id"]})
    # Os autores tambem visitam: os proprios posts (e autor) e os dos outros (sem vinculo).
    for row in users[: len(authors)]:
        kind = next(k for a, k, _ in authors if a == row["id"])
        participates = can_participate(row["birth_date"], row["username"])
        viewers[row["id"]] = (kind, "none", False, False, participates)

    async with SessionLocal() as s:
        await s.execute(insert(User), users)
        await s.execute(insert(Post), posts)
        await s.execute(insert(Follow), follows)
        await s.execute(insert(Block), blocks)
        await s.commit()

    profile_of = {a: (kind, profile) for a, kind, profile in authors}
    combos, checked, mismatches = set(), 0, []
    async with SessionLocal() as s:
        for viewer_id, (v_kind, rel, v_blocks, a_blocks, participates) in viewers.items():
            viewer = await s.get(User, viewer_id)
            seen = set(await s.scalars(select(Post.id).where(visible_posts(viewer))))
            for pid, (author_id, visibility, hidden, deleted) in post_info.items():
                is_author = author_id == viewer_id
                kind, profile = profile_of[author_id]
                expected = can_view_post(
                    is_author=is_author,
                    audience=effective_audience(visibility, profile),
                    follows_accepted=rel == "accepted",
                    viewer_participates=participates,
                    blocked=v_blocks or a_blocks,
                    hidden=hidden,
                    deleted=deleted,
                )
                combo = (
                    v_kind, kind, profile, visibility, is_author, rel, v_blocks, a_blocks,
                    hidden, deleted,
                )  # fmt: skip
                combos.add(combo)
                checked += 1
                if (pid in seen) != expected:
                    mismatches.append(combo)
    assert not mismatches, mismatches[:10]
    # Prova de cobertura: todas as combinacoes possiveis apareceram. Autor nao segue nem bloqueia
    # a si mesmo, e quando visita o proprio post o tipo do visitante e o dele.
    non_author = itertools.product(
        VIEWER_KINDS + AUTHOR_KINDS[2:],  # autores menores sem data tambem visitam os outros
        AUTHOR_KINDS,
        PROFILE_VISIBILITIES,
        POST_VISIBILITIES,
        [False],
        RELATIONS,
        FLAGS,
        FLAGS,
        FLAGS,
        FLAGS,
    )
    expected_non_author = {
        c
        for c in non_author
        # O "menor sem data" so visita como autor (sem vinculo nem bloqueio).
        if c[0] != "minor_without_birth_date" or (c[5] == "none" and not c[6] and not c[7])
    }
    as_author = {
        (k, k, p, v, True, "none", False, False, h, d)
        for k, p, v, h, d in itertools.product(
            AUTHOR_KINDS, PROFILE_VISIBILITIES, POST_VISIBILITIES, FLAGS, FLAGS
        )
    }
    assert combos == expected_non_author | as_author
    assert checked == len(viewers) * len(post_info) == (36 + 9) * 72
    print(f"paridade: {len(combos)} combinacoes, {checked} pares (visitante, post) verificados")


# --- matriz de rotas ------------------------------------------------------------------------


async def _hide(post_id: str) -> None:
    async with SessionLocal() as s:
        await s.execute(update(Post).where(Post.id == UUID(post_id)).values(hidden_at=WHEN))
        await s.commit()


SCENARIOS = ("followers_not_following", "private_profile", "blocked_by_author", "deleted", "hidden")


@pytest.mark.parametrize("scenario", SCENARIOS)
@pytest.mark.parametrize("route", POST_ROUTES, ids=route_id)
async def test_every_post_route_returns_404_when_not_visible(client, route, scenario):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    file_id = await upload(client, ana)
    visibility = "followers" if scenario == "followers_not_following" else "public"
    r = await publish(client, ana, visibility=visibility, attachment_file_ids=[file_id])
    assert r.status_code == 201, r.text
    post_id = r.json()["id"]
    if scenario == "private_profile":
        patch = await client.patch("/me", json={"profile_visibility": "private"}, headers=auth(ana))
        assert patch.status_code == 200
    elif scenario == "blocked_by_author":
        assert (await client.put(f"/blocks/{bia['id']}", headers=auth(ana))).status_code == 204
    elif scenario == "deleted":
        assert (await client.delete(f"/posts/{post_id}", headers=auth(ana))).status_code == 204
    elif scenario == "hidden":
        await _hide(post_id)

    method, path, body = route
    if body and OWN_SUBJECT in body.values():
        subject = await client.post("/subjects", json={"name": "Da Bia"}, headers=auth(bia))
        assert subject.status_code == 201, subject.text
        own = subject.json()["id"]
        body = {k: own if v == OWN_SUBJECT else v for k, v in body.items()}
    r = await client.request(
        method,
        path.format(post_id=post_id, file_id=file_id),
        json=_fill(body, post_id=post_id, file_id=file_id),
        headers=auth(bia),
    )
    assert r.status_code == 404, r.text
    # Mesma resposta de um post/arquivo que nao existe: nada revela o motivo.
    ids = {"post_id": uuid4(), "file_id": uuid4()}
    missing = await client.request(
        method, path.format(**ids), json=_fill(body, **ids), headers=auth(bia)
    )
    assert missing.status_code == 404 and r.json() == missing.json()
    assert r.json()["detail"] != "Not Found"  # a rota existe: o 404 e nosso, nao do roteador
    assert "bloq" not in r.text.lower()
    async with SessionLocal() as s:  # e nenhuma denuncia ficou gravada
        assert await s.scalar(select(func.count()).select_from(Report)) == 0


def _fill(body: dict | None, **ids) -> dict | None:
    """Preenche `{post_id}`/`{file_id}` nos textos do corpo (o alvo da denuncia vai no corpo)."""
    if body is None:
        return None
    return {k: v.format(**ids) if isinstance(v, str) else v for k, v in body.items()}
