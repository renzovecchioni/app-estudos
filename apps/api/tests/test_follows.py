import asyncio
from datetime import UTC, date, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from estudos.core.db import SessionLocal
from estudos.core.ratelimit import reset_all
from estudos.modules.profiles import service
from estudos.modules.profiles.models import Block, Follow
from estudos.modules.users.models import User
from estudos.modules.users.policy import is_restricted_minor
from tests.conftest import auth

ADULT = "2000-01-01"
MINOR = "2015-01-01"


async def make_user(
    client,
    username: str | None,
    visibility: str = "private",
    birth_date: str | None = ADULT,
) -> dict:
    """Cadastra e configura o perfil. Devolve os tokens e `id`/`username`."""
    body = {"email": f"{username or uuid4().hex}@example.com", "password": "senha-forte-123"}
    if birth_date:
        body["birth_date"] = birth_date
    r = await client.post("/auth/register", json=body)
    assert r.status_code == 201, r.text
    tokens = r.json()
    patch: dict = {}
    if username:
        patch["username"] = username
    if visibility != "private":
        patch["profile_visibility"] = visibility
    if patch:
        r = await client.patch("/me", json=patch, headers=auth(tokens))
        assert r.status_code == 200, r.text
    me = (await client.get("/me", headers=auth(tokens))).json()
    return {**tokens, "id": me["id"], "username": username}


async def rows() -> dict[tuple[str, str], str]:
    async with SessionLocal() as s:
        found = await s.execute(select(Follow.follower_id, Follow.followee_id, Follow.status))
        return {(str(a), str(b)): st for a, b, st in found}


async def put_follow(client, who: dict, target: str):
    return await client.put(f"/profiles/{target}/follow", headers=auth(who))


# --- seguir ---------------------------------------------------------------------------------


async def test_follow_public_profile_is_accepted(client):
    ana = await make_user(client, "ana")
    bia = await make_user(client, "bia", "public")
    r = await put_follow(client, ana, "bia")
    assert r.status_code == 200 and r.json() == {"status": "accepted"}
    assert await rows() == {(ana["id"], bia["id"]): "accepted"}


async def test_follow_followers_profile_is_pending_then_accept(client):
    ana = await make_user(client, "ana")
    bia = await make_user(client, "bia", "followers")
    r = await put_follow(client, ana, "bia")
    assert r.json() == {"status": "pending"}
    reqs = await client.get("/follow-requests", headers=auth(bia))
    assert reqs.json() == [{"id": ana["id"], "username": "ana", "display_name": None}]
    assert (
        await client.post(f"/follow-requests/{ana['id']}/accept", headers=auth(bia))
    ).status_code == 204
    assert await rows() == {(ana["id"], bia["id"]): "accepted"}
    assert (await client.get("/follow-requests", headers=auth(bia))).json() == []
    # Repetir depois de aceito devolve o estado atual, sem voltar para pendente.
    assert (await put_follow(client, ana, "bia")).json() == {"status": "accepted"}


async def test_reject_request_removes_the_row(client):
    ana = await make_user(client, "ana")
    bia = await make_user(client, "bia", "followers")
    await put_follow(client, ana, "bia")
    r = await client.post(f"/follow-requests/{ana['id']}/reject", headers=auth(bia))
    assert r.status_code == 204
    assert await rows() == {}
    assert (await client.get("/follow-requests", headers=auth(bia))).json() == []


async def test_follow_private_profile_is_404(client):
    ana = await make_user(client, "ana")
    await make_user(client, "bia", "private")
    assert (await put_follow(client, ana, "bia")).status_code == 404
    assert await rows() == {}


async def test_follow_unknown_username_is_404(client):
    ana = await make_user(client, "ana")
    assert (await put_follow(client, ana, "ninguem")).status_code == 404


async def test_follow_is_case_insensitive(client):
    ana = await make_user(client, "ana")
    await make_user(client, "bia", "public")
    assert (await put_follow(client, ana, "BIA")).json() == {"status": "accepted"}


async def test_follow_self_is_422(client):
    ana = await make_user(client, "ana", "public")
    assert (await put_follow(client, ana, "ana")).status_code == 422
    assert await rows() == {}


async def test_minor_follower_is_403(client):
    kid = await make_user(client, "kid", birth_date=MINOR)
    await make_user(client, "bia", "public")
    r = await put_follow(client, kid, "bia")
    assert r.status_code == 403
    assert "18 anos" in r.json()["detail"]
    assert await rows() == {}


async def test_follower_without_birth_date_is_403(client):
    nodate = await make_user(client, "semdata", birth_date=None)
    await make_user(client, "bia", "public")
    assert (await put_follow(client, nodate, "bia")).status_code == 403


async def test_follower_without_username_is_403(client):
    nameless = await make_user(client, None)
    await make_user(client, "bia", "public")
    assert (await put_follow(client, nameless, "bia")).status_code == 403
    assert await rows() == {}


async def test_minor_target_is_404(client):
    ana = await make_user(client, "ana")
    kid = await make_user(client, "kid", birth_date=MINOR)
    # Perfil de menor nunca e publico pela API; forca o estado ruim no banco (idade mudou).
    async with SessionLocal() as s:
        u = await s.get(User, UUID(kid["id"]))
        u.profile_visibility = "public"
        await s.commit()
    assert (await put_follow(client, ana, "kid")).status_code == 404
    assert await rows() == {}


async def test_target_without_birth_date_is_404(client):
    ana = await make_user(client, "ana")
    nodate = await make_user(client, "semdata", birth_date=None)
    async with SessionLocal() as s:
        u = await s.get(User, UUID(nodate["id"]))
        u.profile_visibility = "public"
        await s.commit()
    assert (await put_follow(client, ana, "semdata")).status_code == 404


async def test_follow_blocked_either_direction_is_404(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    # Ana bloqueou Bia.
    await client.put(f"/blocks/{bia['id']}", headers=auth(ana))
    assert (await put_follow(client, ana, "bia")).status_code == 404
    assert (await put_follow(client, bia, "ana")).status_code == 404
    assert await rows() == {}


async def test_follow_racing_with_block_leaves_no_follow_between_blocked_users(client):
    # T1 confere que nao ha bloqueio, T2 bloqueia e commita, T1 grava: sem trava sobraria um
    # seguimento entre bloqueados que voltaria sozinho ao desbloquear.
    pairs = []
    for i in range(4):
        a = await make_user(client, f"seg{i}a", "public")
        b = await make_user(client, f"seg{i}b", "public")
        pairs.append((a, b))
        reset_all()  # o cadastro tem limite proprio; zera para nao interferir
    for a, b in pairs:
        results = await asyncio.gather(
            put_follow(client, a, b["username"]),
            client.put(f"/blocks/{b['id']}", headers=auth(a)),
        )
        assert [r.status_code for r in results if r.status_code >= 500] == []
    async with SessionLocal() as s:
        found = (await s.execute(select(Follow.follower_id, Follow.followee_id))).all()
        blocks = (await s.execute(select(Block.blocker_id, Block.blocked_id))).all()
    blocked_pairs = {frozenset((x, y)) for x, y in blocks}
    assert len(blocked_pairs) == 4
    assert [f for f in found if frozenset(f) in blocked_pairs] == []


async def test_follow_twice_keeps_one_row(client):
    ana = await make_user(client, "ana")
    bia = await make_user(client, "bia", "followers")
    assert (await put_follow(client, ana, "bia")).json() == {"status": "pending"}
    assert (await put_follow(client, ana, "bia")).json() == {"status": "pending"}
    assert await rows() == {(ana["id"], bia["id"]): "pending"}


async def test_concurrent_follow_creates_one_row(client):
    ana = await make_user(client, "ana")
    bia = await make_user(client, "bia", "public")
    results = await asyncio.gather(*[put_follow(client, ana, "bia") for _ in range(8)])
    assert [r.status_code for r in results] == [200] * 8, [r.text for r in results]
    assert all(r.json() == {"status": "accepted"} for r in results)
    assert await rows() == {(ana["id"], bia["id"]): "accepted"}


async def test_follow_is_rate_limited(client):
    ana = await make_user(client, "ana")
    await make_user(client, "bia", "public")
    codes = [(await put_follow(client, ana, "bia")).status_code for _ in range(31)]
    assert codes[:30] == [200] * 30 and codes[30] == 429


# --- deixar de seguir -------------------------------------------------------------------------


async def test_unfollow_accepted(client):
    ana = await make_user(client, "ana")
    await make_user(client, "bia", "public")
    await put_follow(client, ana, "bia")
    r = await client.delete("/profiles/bia/follow", headers=auth(ana))
    assert r.status_code == 204
    assert await rows() == {}
    # Idempotente, e igual para perfil inexistente (nada a revelar).
    assert (await client.delete("/profiles/bia/follow", headers=auth(ana))).status_code == 204
    assert (await client.delete("/profiles/ninguem/follow", headers=auth(ana))).status_code == 204


async def test_unfollow_cancels_pending_request(client):
    ana = await make_user(client, "ana")
    bia = await make_user(client, "bia", "followers")
    await put_follow(client, ana, "bia")
    assert (await client.delete("/profiles/bia/follow", headers=auth(ana))).status_code == 204
    assert await rows() == {}
    assert (await client.get("/follow-requests", headers=auth(bia))).json() == []


async def test_unfollow_only_touches_my_own_follow(client):
    ana = await make_user(client, "ana")
    cris = await make_user(client, "cris")
    bia = await make_user(client, "bia", "public")
    await put_follow(client, ana, "bia")
    await put_follow(client, cris, "bia")
    await client.delete("/profiles/bia/follow", headers=auth(ana))
    assert await rows() == {(cris["id"], bia["id"]): "accepted"}


# --- pedidos ----------------------------------------------------------------------------------


async def test_requests_are_only_visible_and_actionable_by_the_owner(client):
    ana = await make_user(client, "ana")
    bia = await make_user(client, "bia", "followers")
    cris = await make_user(client, "cris")
    await put_follow(client, ana, "bia")
    # Cris nao ve o pedido e nao pode aceitar nem recusar: 404, e nada muda.
    assert (await client.get("/follow-requests", headers=auth(cris))).json() == []
    for action in ("accept", "reject"):
        r = await client.post(f"/follow-requests/{ana['id']}/{action}", headers=auth(cris))
        assert r.status_code == 404
    # A propria Ana (quem pediu) tambem nao responde ao proprio pedido.
    assert (
        await client.post(f"/follow-requests/{ana['id']}/accept", headers=auth(ana))
    ).status_code == 404
    assert await rows() == {(ana["id"], bia["id"]): "pending"}


async def test_answer_without_request_is_404(client):
    bia = await make_user(client, "bia", "followers")
    ghost = "00000000-0000-4000-8000-000000000000"
    for action in ("accept", "reject"):
        r = await client.post(f"/follow-requests/{ghost}/{action}", headers=auth(bia))
        assert r.status_code == 404


async def test_answer_accepted_row_is_404(client):
    ana = await make_user(client, "ana")
    bia = await make_user(client, "bia", "public")
    await put_follow(client, ana, "bia")  # ja aceito: nao ha pedido pendente
    r = await client.post(f"/follow-requests/{ana['id']}/reject", headers=auth(bia))
    assert r.status_code == 404
    assert await rows() == {(ana["id"], bia["id"]): "accepted"}


async def test_request_from_blocked_user_is_404_and_unchanged(client):
    ana = await make_user(client, "ana")
    bia = await make_user(client, "bia", "followers")
    await put_follow(client, ana, "bia")
    # Bloqueio que sobrou sem apagar a linha (corrida): insere direto, sem service.block.
    async with SessionLocal() as s:
        s.add(Block(blocker_id=UUID(bia["id"]), blocked_id=UUID(ana["id"])))
        await s.commit()
    assert (await client.get("/follow-requests", headers=auth(bia))).json() == []
    for action in ("accept", "reject"):
        r = await client.post(f"/follow-requests/{ana['id']}/{action}", headers=auth(bia))
        assert r.status_code == 404
    assert await rows() == {(ana["id"], bia["id"]): "pending"}


async def test_request_from_user_who_became_minor_cannot_be_accepted(client):
    ana = await make_user(client, "ana")
    bia = await make_user(client, "bia", "followers")
    await put_follow(client, ana, "bia")
    await client.patch("/me", json={"birth_date": MINOR}, headers=auth(ana))
    # Virar menor desfaz o pedido na mesma transacao (Task 7, fix 1).
    assert await rows() == {}
    assert (await client.get("/follow-requests", headers=auth(bia))).json() == []
    r = await client.post(f"/follow-requests/{ana['id']}/accept", headers=auth(bia))
    assert r.status_code == 404
    # Pedido antigo que ficou no banco (dado inconsistente): continua sem poder ser aceito.
    async with SessionLocal() as s:
        s.add(Follow(follower_id=UUID(ana["id"]), followee_id=UUID(bia["id"]), status="pending"))
        await s.commit()
    assert (await client.get("/follow-requests", headers=auth(bia))).json() == []
    r = await client.post(f"/follow-requests/{ana['id']}/accept", headers=auth(bia))
    assert r.status_code == 404
    assert await rows() == {(ana["id"], bia["id"]): "pending"}
    # Recusar continua possivel: so apaga o pedido.
    r = await client.post(f"/follow-requests/{ana['id']}/reject", headers=auth(bia))
    assert r.status_code == 204 and await rows() == {}


# --- listas -----------------------------------------------------------------------------------


async def test_lists_show_accepted_only(client):
    ana = await make_user(client, "ana", "followers")
    cris = await make_user(client, "cris", "public")
    bia = await make_user(client, "bia", "public")
    await put_follow(client, ana, "bia")
    await put_follow(client, cris, "bia")
    r = await client.get("/profiles/bia/followers", headers=auth(ana))
    assert r.status_code == 200
    assert {p["username"] for p in r.json()["items"]} == {"ana", "cris"}
    assert r.json()["next_cursor"] is None
    r = await client.get("/profiles/ana/following", headers=auth(bia))
    # Ana so deixa seguidores aceitos verem a lista: Bia nao ve.
    assert r.status_code == 404
    r = await client.get("/profiles/ana/following", headers=auth(ana))
    assert [p["username"] for p in r.json()["items"]] == ["bia"]


async def test_pending_is_not_listed_as_follower(client):
    ana = await make_user(client, "ana")
    bia = await make_user(client, "bia", "followers")
    await put_follow(client, ana, "bia")
    r = await client.get("/profiles/bia/followers", headers=auth(bia))
    assert r.json() == {"items": [], "next_cursor": None}


async def test_followers_list_hidden_from_strangers_on_followers_profile(client):
    ana = await make_user(client, "ana")
    bia = await make_user(client, "bia", "followers")
    cris = await make_user(client, "cris")
    await put_follow(client, ana, "bia")
    await client.post(f"/follow-requests/{ana['id']}/accept", headers=auth(bia))
    await put_follow(client, cris, "bia")  # pendente: ainda nao e seguidor aceito
    for path in ("followers", "following"):
        assert (await client.get(f"/profiles/bia/{path}", headers=auth(cris))).status_code == 404
        assert (await client.get(f"/profiles/bia/{path}", headers=auth(ana))).status_code == 200
        assert (await client.get(f"/profiles/bia/{path}", headers=auth(bia))).status_code == 200


async def test_private_profile_lists_only_for_owner(client):
    ana = await make_user(client, "ana")
    bia = await make_user(client, "bia")
    assert (await client.get("/profiles/ana/followers", headers=auth(bia))).status_code == 404
    assert (await client.get("/profiles/ana/followers", headers=auth(ana))).status_code == 200


async def test_list_of_unknown_profile_is_404(client):
    ana = await make_user(client, "ana")
    assert (await client.get("/profiles/ninguem/followers", headers=auth(ana))).status_code == 404


async def test_lists_exclude_blocked_and_minors(client):
    bia = await make_user(client, "bia", "public")
    viewer = await make_user(client, "viewer")
    blocked = await make_user(client, "blocked", "public")
    blocker = await make_user(client, "blocker", "public")
    kid = await make_user(client, "kid", "public")
    okay = await make_user(client, "okay", "public")
    nameless = await make_user(client, None, "public")
    for who in (blocked, blocker, kid, okay):
        await put_follow(client, who, "bia")
    # Quem virou menor depois de seguir e quem ficou sem username somem; Bia ainda os segue.
    # Data de nascimento direto no banco: o PATCH /me forcaria o perfil de volta a privado e o
    # filtro de perfil privado excluiria o `kid` sozinho, sem provar o `_participant_filter`.
    async with SessionLocal() as s:
        (await s.get(User, UUID(kid["id"]))).birth_date = date.fromisoformat(MINOR)
        s.add(
            Follow(follower_id=UUID(nameless["id"]), followee_id=UUID(bia["id"]), status="accepted")
        )
        s.add(Block(blocker_id=UUID(viewer["id"]), blocked_id=UUID(blocked["id"])))
        s.add(Block(blocker_id=UUID(blocker["id"]), blocked_id=UUID(viewer["id"])))
        await s.commit()
    r = await client.get("/profiles/bia/followers", headers=auth(viewer))
    assert [p["username"] for p in r.json()["items"]] == ["okay"]
    # Para outra pessoa que nao bloqueou ninguem, os adultos continuam na lista.
    r = await client.get("/profiles/bia/followers", headers=auth(bia))
    assert {p["username"] for p in r.json()["items"]} == {"blocked", "blocker", "okay"}


async def test_blocked_viewer_cannot_see_the_list(client):
    ana = await make_user(client, "ana")
    bia = await make_user(client, "bia", "public")
    await client.put(f"/blocks/{ana['id']}", headers=auth(bia))
    assert (await client.get("/profiles/bia/followers", headers=auth(ana))).status_code == 404


async def test_list_pagination_with_cursor(client):
    bia = await make_user(client, "bia", "public")
    base = datetime(2026, 1, 1, tzinfo=UTC)
    ids: list[UUID] = []
    async with SessionLocal() as s:
        for i in range(25):
            u = User(
                email=f"u{i}@example.com",
                password_hash="x",
                username=f"u{i:02d}",
                profile_visibility="public",
                birth_date=date(2000, 1, 1),
            )
            s.add(u)
            await s.flush()
            ids.append(u.id)
            # Dois seguem no mesmo instante: o desempate e o id.
            when = base + timedelta(minutes=min(i, 23))
            s.add(
                Follow(
                    follower_id=u.id,
                    followee_id=UUID(bia["id"]),
                    status="accepted",
                    created_at=when,
                )
            )
        await s.commit()
    first = (await client.get("/profiles/bia/followers", headers=auth(bia))).json()
    assert len(first["items"]) == 20 and first["next_cursor"]
    second = (
        await client.get(
            "/profiles/bia/followers", params={"cursor": first["next_cursor"]}, headers=auth(bia)
        )
    ).json()
    assert len(second["items"]) == 5 and second["next_cursor"] is None
    got = [p["id"] for p in first["items"] + second["items"]]
    assert len(set(got)) == 25  # sem repetir nem pular, mesmo com data empatada
    assert {UUID(i) for i in got} == set(ids)
    # Mais recentes primeiro.
    assert first["items"][0]["username"] in {"u23", "u24"}
    assert second["items"][-1]["username"] == "u00"


async def test_list_rejects_bad_cursor(client):
    ana = await make_user(client, "ana")
    r = await client.get("/profiles/ana/followers", params={"cursor": "lixo"}, headers=auth(ana))
    assert r.status_code == 422


# --- regras auxiliares ------------------------------------------------------------------------


def test_adult_cutoff_matches_is_restricted_minor():
    for today in (date(2026, 12, 23), date(2028, 2, 29), date(2024, 2, 29), date(2026, 3, 1)):
        cutoff = service._adult_cutoff(today)
        for delta in (-2, -1, 0, 1, 2):
            born = cutoff + timedelta(days=delta)
            assert (born > cutoff) == is_restricted_minor(born, today), (today, born)


async def test_requires_login(client):
    ghost = "00000000-0000-4000-8000-000000000000"
    for method, path in (
        ("PUT", "/profiles/ana/follow"),
        ("DELETE", "/profiles/ana/follow"),
        ("GET", "/follow-requests"),
        ("POST", f"/follow-requests/{ghost}/accept"),
        ("POST", f"/follow-requests/{ghost}/reject"),
        ("GET", "/profiles/ana/followers"),
        ("GET", "/profiles/ana/following"),
    ):
        assert (await client.request(method, path)).status_code == 401, (method, path)


async def test_lists_exclude_private_profiles_for_other_viewers(client):
    bia = await make_user(client, "bia", "public")
    quiet = await make_user(client, "quiet", "private")
    open_ = await make_user(client, "openp", "public")
    circle = await make_user(client, "circle", "followers")
    turned = await make_user(client, "turned", "public")
    stranger = await make_user(client, "stranger", "public")
    # Perfil privado de adulto pode seguir (o seguimento nao exige perfil publico).
    for who in (quiet, open_, circle, turned):
        assert (await put_follow(client, who, "bia")).status_code == 200
    # Quem Bia segue: um que continua publico e outro que depois ficou privado.
    await put_follow(client, bia, "openp")
    await put_follow(client, bia, "turned")
    await client.patch("/me", json={"profile_visibility": "private"}, headers=auth(turned))
    r = await client.get("/profiles/bia/followers", headers=auth(stranger))
    assert {p["username"] for p in r.json()["items"]} == {"openp", "circle"}
    r = await client.get("/profiles/bia/following", headers=auth(stranger))
    assert [p["username"] for p in r.json()["items"]] == ["openp"]


async def test_owner_sees_followers_who_turned_private_and_can_block_them(client):
    bia = await make_user(client, "bia", "public")
    quiet = await make_user(client, "quiet", "private")
    turned = await make_user(client, "turned", "public")
    for who in (quiet, turned):
        await put_follow(client, who, "bia")
    await client.patch("/me", json={"profile_visibility": "private"}, headers=auth(turned))
    r = await client.get("/profiles/bia/followers", headers=auth(bia))
    assert {p["username"] for p in r.json()["items"]} == {"quiet", "turned"}
    # O dono ve quem o segue e pode bloquear; depois do bloqueio a pessoa some da lista.
    assert (await client.put(f"/blocks/{turned['id']}", headers=auth(bia))).status_code == 204
    r = await client.get("/profiles/bia/followers", headers=auth(bia))
    assert [p["username"] for p in r.json()["items"]] == ["quiet"]


async def test_owner_sees_followee_who_turned_private_in_own_following(client):
    bia = await make_user(client, "bia", "public")
    turned = await make_user(client, "turned", "public")
    await make_user(client, "openp", "public")
    await put_follow(client, bia, "turned")
    await put_follow(client, bia, "openp")
    await client.patch("/me", json={"profile_visibility": "private"}, headers=auth(turned))
    r = await client.get("/profiles/bia/following", headers=auth(bia))
    assert {p["username"] for p in r.json()["items"]} == {"turned", "openp"}


# --- virar menor restrito desfaz os seguimentos ----------------------------------------------


@pytest.mark.parametrize("new_birth", [MINOR, None], ids=["menor", "sem_data"])
async def test_becoming_restricted_minor_drops_follows_in_both_directions(client, new_birth):
    ana = await make_user(client, "ana", "followers")
    cris = await make_user(client, "cris", "followers")
    bia = await make_user(client, "bia", "public")
    dan = await make_user(client, "dan")
    keep = await make_user(client, "keep")
    await put_follow(client, bia, "ana")
    await client.post(f"/follow-requests/{bia['id']}/accept", headers=auth(ana))
    await put_follow(client, bia, "cris")  # pedido pendente enviado
    await put_follow(client, dan, "bia")  # bia e seguida por um adulto
    await put_follow(client, keep, "ana")  # vinculo de terceiros: nao muda
    before = await rows()
    assert before[(bia["id"], ana["id"])] == "accepted"
    assert before[(bia["id"], cris["id"])] == "pending"
    assert before[(dan["id"], bia["id"])] == "accepted"

    r = await client.patch("/me", json={"birth_date": new_birth}, headers=auth(bia))
    assert r.status_code == 200, r.text
    assert r.json()["profile_visibility"] == "private"
    after = await rows()
    assert not any(bia["id"] in pair for pair in after)
    assert after[(keep["id"], ana["id"])] == "pending"
    # Listas e contagens do seguido/seguidor ja nao incluem bia.
    r = await client.get("/profiles/ana/followers", headers=auth(ana))
    assert [p["username"] for p in r.json()["items"]] == []
    r = await client.get("/profiles/dan/following", headers=auth(dan))
    assert r.json()["items"] == []
    assert (await client.get("/profiles/dan", headers=auth(dan))).json()["following_count"] == 0


async def test_adult_birth_date_change_keeps_follows(client):
    await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    await put_follow(client, bia, "ana")
    r = await client.patch("/me", json={"birth_date": "1999-05-05"}, headers=auth(bia))
    assert r.status_code == 200
    assert len(await rows()) == 1
