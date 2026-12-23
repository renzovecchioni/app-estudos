from uuid import UUID

from sqlalchemy import select

from estudos.core.db import SessionLocal
from estudos.modules.profiles import service
from estudos.modules.profiles.models import Block, Follow
from tests.conftest import auth, register


async def _me(client, tokens) -> dict:
    r = await client.get("/me", headers=auth(tokens))
    assert r.status_code == 200, r.text
    return r.json()


async def _follow(a: str, b: str) -> None:
    async with SessionLocal() as s:
        s.add(Follow(follower_id=UUID(a), followee_id=UUID(b), status="accepted"))
        await s.commit()


async def _follows() -> set[tuple[str, str]]:
    async with SessionLocal() as s:
        rows = await s.execute(select(Follow.follower_id, Follow.followee_id))
        return {(str(a), str(b)) for a, b in rows}


async def test_block_and_list(client, ana, bia):
    me_b = await _me(client, bia)
    await client.patch("/me", json={"username": "bia", "display_name": "Bia"}, headers=auth(bia))
    r = await client.put(f"/blocks/{me_b['id']}", headers=auth(ana))
    assert r.status_code == 204
    r = await client.get("/blocks", headers=auth(ana))
    assert r.status_code == 200
    assert r.json() == [{"id": me_b["id"], "username": "bia", "display_name": "Bia"}]


async def test_block_is_idempotent(client, ana, bia):
    uid = (await _me(client, bia))["id"]
    assert (await client.put(f"/blocks/{uid}", headers=auth(ana))).status_code == 204
    assert (await client.put(f"/blocks/{uid}", headers=auth(ana))).status_code == 204
    assert len((await client.get("/blocks", headers=auth(ana))).json()) == 1


async def test_unblock(client, ana, bia):
    uid = (await _me(client, bia))["id"]
    await client.put(f"/blocks/{uid}", headers=auth(ana))
    assert (await client.delete(f"/blocks/{uid}", headers=auth(ana))).status_code == 204
    assert (await client.get("/blocks", headers=auth(ana))).json() == []


async def test_unblock_missing_is_204(client, ana, bia):
    uid = (await _me(client, bia))["id"]
    assert (await client.delete(f"/blocks/{uid}", headers=auth(ana))).status_code == 204
    r = await client.delete("/blocks/00000000-0000-4000-8000-000000000000", headers=auth(ana))
    assert r.status_code == 204


async def test_block_self_is_422(client, ana):
    uid = (await _me(client, ana))["id"]
    assert (await client.put(f"/blocks/{uid}", headers=auth(ana))).status_code == 422


async def test_block_unknown_user_is_404(client, ana):
    r = await client.put("/blocks/00000000-0000-4000-8000-000000000000", headers=auth(ana))
    assert r.status_code == 404


async def test_block_removes_follows_both_ways(client, ana, bia):
    a, b = (await _me(client, ana))["id"], (await _me(client, bia))["id"]
    await _follow(a, b)
    await _follow(b, a)
    assert len(await _follows()) == 2
    assert (await client.put(f"/blocks/{b}", headers=auth(ana))).status_code == 204
    assert await _follows() == set()


async def test_block_keeps_unrelated_follows(client, ana, bia):
    cris = await register(client, "cris@example.com")
    a, b, c = [(await _me(client, t))["id"] for t in (ana, bia, cris)]
    await _follow(c, a)
    await _follow(b, c)
    await client.put(f"/blocks/{b}", headers=auth(ana))
    assert await _follows() == {(c, a), (b, c)}


async def test_blocked_list_only_shows_my_blocks_not_who_blocked_me(client, ana, bia):
    a = (await _me(client, ana))["id"]
    await client.put(f"/blocks/{a}", headers=auth(bia))
    assert (await client.get("/blocks", headers=auth(ana))).json() == []


async def test_blocked_ids_covers_both_directions(client, ana, bia):
    cris = await register(client, "cris@example.com")
    dani = await register(client, "dani@example.com")
    a, b, c, d = [UUID((await _me(client, t))["id"]) for t in (ana, bia, cris, dani)]
    async with SessionLocal() as s:
        s.add_all([Block(blocker_id=a, blocked_id=b), Block(blocker_id=c, blocked_id=a)])
        await s.commit()
    async with SessionLocal() as s:
        assert await service.blocked_ids(s, a) == {b, c}
        assert await service.blocked_ids(s, b) == {a}
        assert await service.blocked_ids(s, d) == set()
        assert await service.is_blocked_between(s, a, b) is True
        assert await service.is_blocked_between(s, b, a) is True
        assert await service.is_blocked_between(s, c, a) is True
        assert await service.is_blocked_between(s, b, c) is False


async def test_isolated_between_users(client, ana, bia):
    cris = await register(client, "cris@example.com")
    c = (await _me(client, cris))["id"]
    await client.put(f"/blocks/{c}", headers=auth(ana))
    assert (await client.get("/blocks", headers=auth(bia))).json() == []
    # Desbloquear nao mexe no bloqueio de outra pessoa.
    await client.delete(f"/blocks/{c}", headers=auth(bia))
    assert len((await client.get("/blocks", headers=auth(ana))).json()) == 1


async def test_requires_login(client, ana):
    uid = (await _me(client, ana))["id"]
    assert (await client.get("/blocks")).status_code == 401
    assert (await client.put(f"/blocks/{uid}")).status_code == 401
    assert (await client.delete(f"/blocks/{uid}")).status_code == 401
