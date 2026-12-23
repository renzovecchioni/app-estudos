"""Paridade entre a regra pura (`can_view_post`) e o predicado SQL (`visible_posts`).

Toda leitura de post passa pelo SQL; a regra pura e a especificacao. Aqui as duas sao comparadas
no produto cartesiano COMPLETO das dimensoes (nada de amostra), gravado no banco.
"""

import itertools
from datetime import UTC, date, datetime
from uuid import UUID, uuid4

import pytest
from sqlalchemy import insert, select, update

from estudos.core.db import SessionLocal
from estudos.modules.profiles.models import Block, Follow
from estudos.modules.profiles.policy import can_view_post, effective_audience
from estudos.modules.social.models import Post
from estudos.modules.social.visibility import visible_posts
from estudos.modules.users.models import User
from tests.conftest import auth
from tests.post_routes import POST_ROUTES, route_id
from tests.test_follows import make_user
from tests.test_posts_create import publish, upload

POST_VISIBILITIES = ("public", "followers")
PROFILE_VISIBILITIES = ("public", "followers", "private")
# O tipo do autor nao entra na regra pura: a dimensao existe para provar que o SQL tambem ignora.
AUTHOR_KINDS = ("adult", "adult_without_username", "minor_without_birth_date")
RELATIONS = ("none", "pending", "accepted")
FLAGS = (False, True)
WHEN = datetime(2026, 12, 1, tzinfo=UTC)


def _user_row(kind: str, profile_visibility: str) -> dict:
    uid = uuid4()
    return {
        "id": uid,
        "email": f"{uid.hex}@example.com",
        "password_hash": "x",
        "username": None if kind == "adult_without_username" else f"u{uid.hex[:20]}",
        "birth_date": None if kind == "minor_without_birth_date" else date(2000, 1, 1),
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
    viewers = {}  # id -> (relation, blocks_author, blocked_by_author)
    for relation, v_blocks, a_blocks in itertools.product(RELATIONS, FLAGS, FLAGS):
        row = _user_row("adult", "public")
        users.append(row)
        viewers[row["id"]] = (relation, v_blocks, a_blocks)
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
    for author_id, _, _ in authors:
        viewers[author_id] = ("none", False, False)

    async with SessionLocal() as s:
        await s.execute(insert(User), users)
        await s.execute(insert(Post), posts)
        await s.execute(insert(Follow), follows)
        await s.execute(insert(Block), blocks)
        await s.commit()

    profile_of = {a: (kind, profile) for a, kind, profile in authors}
    combos, checked, mismatches = set(), 0, []
    async with SessionLocal() as s:
        for viewer_id, (relation, v_blocks, a_blocks) in viewers.items():
            viewer = await s.get(User, viewer_id)
            seen = set(await s.scalars(select(Post.id).where(visible_posts(viewer))))
            for pid, (author_id, visibility, hidden, deleted) in post_info.items():
                is_author = author_id == viewer_id
                kind, profile = profile_of[author_id]
                rel = relation if viewer_id not in profile_of else "none"
                expected = can_view_post(
                    is_author=is_author,
                    audience=effective_audience(visibility, profile),
                    follows_accepted=rel == "accepted",
                    blocked=v_blocks or a_blocks,
                    hidden=hidden,
                    deleted=deleted,
                )
                combos.add(
                    (kind, profile, visibility, is_author, rel, v_blocks, a_blocks, hidden, deleted)
                )
                checked += 1
                if (pid in seen) != expected:
                    mismatches.append((kind, profile, visibility, is_author, rel, hidden, deleted))
    assert not mismatches, mismatches[:10]
    # Prova de cobertura: todas as combinacoes possiveis apareceram (autor nao bloqueia a si
    # mesmo nem segue a si mesmo: essas nao existem).
    non_author = itertools.product(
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
    as_author = itertools.product(
        AUTHOR_KINDS, PROFILE_VISIBILITIES, POST_VISIBILITIES, [True], ["none"], [False],
        [False], FLAGS, FLAGS,
    )  # fmt: skip
    assert combos == set(non_author) | set(as_author)
    assert len(combos) == 936 and checked == len(viewers) * len(post_info) == 21 * 72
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
    r = await client.request(
        method, path.format(post_id=post_id, file_id=file_id), json=body, headers=auth(bia)
    )
    assert r.status_code == 404, r.text
    # Mesma resposta de um post/arquivo que nao existe: nada revela o motivo.
    missing = await client.request(
        method, path.format(post_id=uuid4(), file_id=uuid4()), json=body, headers=auth(bia)
    )
    assert missing.status_code == 404 and r.json() == missing.json()
    assert r.json()["detail"] != "Not Found"  # a rota existe: o 404 e nosso, nao do roteador
    assert "bloq" not in r.text.lower()
