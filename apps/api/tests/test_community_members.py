"""Membros: entrar, pedir, aprovar, sair, papeis, remover, banir e a saida de quem vira menor."""

import asyncio
from datetime import date, timedelta
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import func, insert, select, text, update

from estudos.core.db import SessionLocal
from estudos.core.ratelimit import reset_all
from estudos.modules.communities import events, members, policy, service
from estudos.modules.communities.models import (
    Channel,
    ChannelMember,
    Community,
    CommunityMember,
    Invitation,
)
from estudos.modules.communities.schemas import CommunityIn, CommunityUpdate
from estudos.modules.profiles.models import Block
from estudos.modules.users.models import User
from tests.conftest import auth
from tests.queries import count_queries
from tests.test_communities import (
    NOT_FOUND,
    WHEN,
    create,
    created,
    detail,
    ids,
    mine,
    seed,
    set_member,
    slow_commit,  # noqa: F401  (fixture)
)
from tests.test_follows import ADULT, MINOR, make_user
from tests.test_posts_create import upload

LAST_ADMIN = {"detail": "Transfira a administracao ou apague a comunidade"}
MEMBER_FIELDS = {"id", "username", "display_name", "avatar_file_id", "role", "joined_at"}


async def call(client, who, method, cid, path, body=None):
    return await client.request(method, f"/communities/{cid}{path}", json=body, headers=auth(who))


async def join(client, who, cid):
    return await call(client, who, "POST", cid, "/join")


async def leave(client, who, cid):
    return await call(client, who, "DELETE", cid, "/membership")


async def answer(client, who, cid, target, accept=True):
    return await call(client, who, "PUT", cid, f"/requests/{target['id']}", {"accept": accept})


async def set_role(client, who, cid, target, role):
    return await call(client, who, "PUT", cid, f"/members/{target['id']}/role", {"role": role})


async def remove(client, who, cid, target):
    return await call(client, who, "DELETE", cid, f"/members/{target['id']}")


async def ban(client, who, cid, target):
    return await call(client, who, "PUT", cid, f"/bans/{target['id']}")


async def unban(client, who, cid, target):
    return await call(client, who, "DELETE", cid, f"/bans/{target['id']}")


async def users(client, *names) -> list[dict]:
    return [await make_user(client, n) for n in names]


async def rows(cid) -> dict[str, tuple[str, str]]:
    """{user_id: (status, papel)} gravado no banco."""
    async with SessionLocal() as s:
        found = await s.scalars(
            select(CommunityMember).where(CommunityMember.community_id == UUID(str(cid)))
        )
        return {str(m.user_id): (m.status, m.role) for m in found}


async def fill_users(n: int, *, username=True) -> list[UUID]:
    """Usuarios adultos gravados direto no banco."""
    new = [
        {
            "id": uuid4(),
            "email": f"{uuid4().hex}@example.com",
            "password_hash": "x",
            "birth_date": date(1990, 1, 1),
            "username": f"u{uuid4().hex[:20]}" if username else None,
        }
        for _ in range(n)
    ]
    async with SessionLocal() as s:
        await s.execute(insert(User), new)
        await s.commit()
    return [u["id"] for u in new]


async def fill_members(cid, n: int, status="active", *, username=True) -> list[str]:
    """`n` vinculos novos; o i-esimo entrou i minutos depois de WHEN."""
    new = await fill_users(n, username=username)
    async with SessionLocal() as s:
        await s.execute(
            insert(CommunityMember),
            [
                {
                    "community_id": UUID(cid),
                    "user_id": u,
                    "role": "member",
                    "status": status,
                    "created_at": WHEN + timedelta(minutes=i),
                }
                for i, u in enumerate(new)
            ],
        )
        await s.commit()
    return [str(u) for u in new]


async def joined_at(cid, who, minutes: int):
    async with SessionLocal() as s:
        await s.execute(
            update(CommunityMember)
            .where(
                CommunityMember.community_id == UUID(cid),
                CommunityMember.user_id == UUID(who["id"]),
            )
            .values(created_at=WHEN + timedelta(minutes=minutes))
        )
        await s.commit()


@pytest.fixture
def revoked(monkeypatch):
    calls = []

    async def record(session, user_id, community_id):
        calls.append((str(user_id), str(community_id)))

    monkeypatch.setattr(events, "revoke_community", record)
    return calls


# --- entrar -----------------------------------------------------------------------------------


async def test_join_open_is_active_and_repeating_changes_nothing(client):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana)
    for _ in range(2):
        r = await join(client, bia, c["id"])
        assert r.status_code == 200 and r.json() == {"status": "active", "role": "member"}
    assert (await rows(c["id"]))[bia["id"]] == ("active", "member")
    # Entrar de novo nao rebaixa quem ja tem papel.
    r = await join(client, ana, c["id"])
    assert r.json() == {"status": "active", "role": "admin"}
    assert (await detail(client, bia, c["id"])).json()["member_count"] == 2


async def test_join_approval_is_pending_and_gives_nothing_more(client):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana, join_policy="approval")
    async with SessionLocal() as s:
        s.add(Channel(community_id=UUID(c["id"]), name="S", name_key="s", visibility="private"))
        await s.commit()
    for _ in range(2):
        r = await join(client, bia, c["id"])
        assert r.status_code == 200 and r.json() == {"status": "pending", "role": None}
    d = (await detail(client, bia, c["id"])).json()
    assert (d["my_role"], d["my_status"], d["member_count"]) == (None, "pending", 1)
    assert [x["name"] for x in d["channels"]] == ["Geral"]
    for r in (
        await call(client, bia, "GET", c["id"], "/requests"),
        await answer(client, bia, c["id"], bia),
        await set_role(client, bia, c["id"], bia, "admin"),
        await remove(client, bia, c["id"], ana),
        await ban(client, bia, c["id"], ana),
        await unban(client, bia, c["id"], bia),
    ):
        assert r.status_code == 403, r.text
    assert await rows(c["id"]) == {
        ana["id"]: ("active", "admin"),
        bia["id"]: ("pending", "member"),
    }


async def test_join_turns_old_request_into_membership_when_policy_became_open(client):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana, join_policy="approval")
    await join(client, bia, c["id"])
    r = await client.patch(
        f"/communities/{c['id']}", json={"join_policy": "open"}, headers=auth(ana)
    )
    assert r.status_code == 200
    assert (await join(client, bia, c["id"])).json()["status"] == "active"


async def test_join_refusals_are_the_same_404(client):
    ana, bia, caio = await users(client, "ana", "bia", "caio")
    leo = await make_user(client, "leo", birth_date=MINOR)
    zoe = await make_user(client, None)
    private = await created(client, ana, visibility="private")
    public = await created(client, ana)
    await set_member(public["id"], caio, status="banned")
    for who, cid in (
        (bia, private["id"]),
        (caio, public["id"]),
        (leo, public["id"]),
        (zoe, public["id"]),
        (bia, uuid4()),
    ):
        r = await join(client, who, cid)
        assert r.status_code == 404 and r.json() == NOT_FOUND
    assert len(await rows(private["id"])) == 1 and len(await rows(public["id"])) == 2


async def test_active_member_of_private_joining_gets_current_state(client):
    ana = await make_user(client, "ana")
    leo = await make_user(client, "leo", birth_date=MINOR)
    c = await created(client, ana, visibility="private")
    await set_member(c["id"], leo, role="moderator")
    r = await join(client, leo, c["id"])
    assert r.status_code == 200 and r.json() == {"status": "active", "role": "moderator"}


async def test_membership_limit_on_join_and_on_approval(client):
    ana, bia = await users(client, "ana", "bia")
    open_ = await created(client, ana)
    approval = await created(client, ana, join_policy="approval")
    await join(client, bia, approval["id"])
    joined = await seed(50, member=bia)
    assert (await join(client, bia, open_["id"])).status_code == 409
    assert (await answer(client, ana, approval["id"], bia)).status_code == 409
    assert (await rows(approval["id"]))[bia["id"]][0] == "pending"
    assert (await join(client, bia, joined[0])).status_code == 200  # ja e membro
    assert (await leave(client, bia, joined[0])).status_code == 200
    assert (await join(client, bia, open_["id"])).status_code == 200


async def test_pending_request_limits(client):
    ana, bia, caio = await users(client, "ana", "bia", "caio")
    c = await created(client, ana, join_policy="approval")
    waiting = await fill_members(c["id"], policy.MAX_PENDING_REQUESTS, "pending")
    # Quem perdeu o username nao aparece na fila nem gasta lugar nela.
    await fill_members(c["id"], 3, "pending", username=False)
    assert (await join(client, bia, c["id"])).status_code == 409
    listed = (await call(client, ana, "GET", c["id"], "/requests")).json()
    assert [x["id"] for x in listed] == waiting[: members.REQUESTS_LIMIT]  # mais antigos antes
    await answer(client, ana, c["id"], {"id": waiting[0]}, accept=False)
    assert (await join(client, bia, c["id"])).status_code == 200

    for cid in await seed(policy.MAX_REQUESTS_PER_USER, join_policy="approval"):
        await set_member(cid, caio, status="pending")
    await answer(client, ana, c["id"], {"id": waiting[1]}, accept=False)
    assert (await join(client, caio, c["id"])).status_code == 409


async def test_join_is_rate_limited(client):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana)
    for _ in range(20):
        assert (await join(client, bia, c["id"])).status_code == 200
    assert (await join(client, bia, c["id"])).status_code == 429


@pytest.mark.parametrize("join_policy,status", [("open", "active"), ("approval", "pending")])
async def test_three_simultaneous_joins_make_one_row(client, slow_commit, join_policy, status):  # noqa: F811
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana, join_policy=join_policy)
    results = await asyncio.gather(*[join(client, bia, c["id"]) for _ in range(3)])
    assert [r.status_code for r in results] == [200] * 3, [r.text for r in results]
    assert {r.json()["status"] for r in results} == {status}
    assert len(await rows(c["id"])) == 2


async def test_simultaneous_joins_respect_membership_limit(client, slow_commit):  # noqa: F811
    bia = await make_user(client, "bia")
    await seed(49, member=bia)
    targets = await seed(3)
    results = await asyncio.gather(*[join(client, bia, cid) for cid in targets])
    assert sorted(r.status_code for r in results) == [200, 409, 409], [r.text for r in results]


async def test_joining_and_creating_together_respect_membership_limit(client, slow_commit):  # noqa: F811
    bia = await make_user(client, "bia")
    await seed(49, member=bia)
    [target] = await seed(1)
    results = await asyncio.gather(join(client, bia, target), create(client, bia))
    assert sorted(r.status_code for r in results) == [200, 409], [r.text for r in results]


async def test_simultaneous_requests_respect_the_queue_limit(client, slow_commit):  # noqa: F811
    ana, *others = await users(client, "ana", "bia", "caio", "duda")
    c = await created(client, ana, join_policy="approval")
    await fill_members(c["id"], policy.MAX_PENDING_REQUESTS - 1, "pending")
    results = await asyncio.gather(*[join(client, who, c["id"]) for who in others])
    assert sorted(r.status_code for r in results) == [200, 409, 409], [r.text for r in results]


# --- pedidos ----------------------------------------------------------------------------------


@pytest.mark.parametrize("role", ["admin", "moderator"])
async def test_moderation_lists_and_answers_requests(client, role):
    ana, mod, bia, caio = await users(client, "ana", "mod", "bia", "caio")
    c = await created(client, ana, join_policy="approval")
    await set_member(c["id"], mod, role=role)
    await join(client, bia, c["id"])
    await join(client, caio, c["id"])
    r = await call(client, mod, "GET", c["id"], "/requests")
    assert [x["id"] for x in r.json()] == [bia["id"], caio["id"]]
    assert set(r.json()[0]) == {
        "id", "username", "display_name", "avatar_file_id", "requested_at",
    }  # fmt: skip
    assert "example.com" not in r.text and ADULT not in r.text

    r = await answer(client, mod, c["id"], bia)
    assert r.status_code == 200 and r.json() == {"status": "active", "role": "member"}
    r = await answer(client, mod, c["id"], caio, accept=False)
    assert r.status_code == 200 and r.json() == {"status": "none", "role": None}
    found = await rows(c["id"])
    assert found[bia["id"]] == ("active", "member") and caio["id"] not in found
    # Aprovar de novo e inocuo; recusar quem ja entrou ou quem nao pediu e 404.
    assert (await answer(client, mod, c["id"], bia)).status_code == 200
    assert (await answer(client, mod, c["id"], bia, accept=False)).status_code == 404
    assert (await answer(client, mod, c["id"], caio)).status_code == 404
    assert (await answer(client, mod, c["id"], {"id": uuid4()})).status_code == 404
    assert (await rows(c["id"]))[bia["id"]] == ("active", "member")
    # Recusado pode pedir de novo.
    assert (await join(client, caio, c["id"])).json()["status"] == "pending"


async def test_member_and_visitor_cannot_see_or_answer_requests(client):
    ana, bia, caio = await users(client, "ana", "bia", "caio")
    c = await created(client, ana, join_policy="approval")
    await join(client, caio, c["id"])
    for _ in range(2):  # visitante e depois membro
        assert (await call(client, bia, "GET", c["id"], "/requests")).status_code == 403
        assert (await answer(client, bia, c["id"], caio)).status_code == 403
        await set_member(c["id"], bia)
    assert (await rows(c["id"]))[caio["id"]][0] == "pending"


async def test_approval_never_uses_the_role_of_the_request(client):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana, join_policy="approval")
    await set_member(c["id"], bia, status="pending", role="admin")
    assert (await answer(client, ana, c["id"], bia)).json()["role"] == "member"
    assert (await rows(c["id"]))[bia["id"]] == ("active", "member")


async def test_requests_of_blocked_or_no_longer_participating_are_404(client):
    ana, bia, caio = await users(client, "ana", "bia", "caio")
    c = await created(client, ana, join_policy="approval")
    await join(client, bia, c["id"])
    await join(client, caio, c["id"])
    await client.put(f"/blocks/{ana['id']}", headers=auth(bia))
    await client.patch("/me", json={"username": None}, headers=auth(caio))
    assert (await call(client, ana, "GET", c["id"], "/requests")).json() == []
    for who in (bia, caio):
        assert (await answer(client, ana, c["id"], who)).status_code == 404
        assert (await rows(c["id"]))[who["id"]][0] == "pending"


async def test_three_simultaneous_approvals(client, slow_commit):  # noqa: F811
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana, join_policy="approval")
    await join(client, bia, c["id"])
    results = await asyncio.gather(*[answer(client, ana, c["id"], bia) for _ in range(3)])
    assert [r.status_code for r in results] == [200] * 3, [r.text for r in results]
    assert (await rows(c["id"]))[bia["id"]] == ("active", "member")
    assert (await detail(client, ana, c["id"])).json()["member_count"] == 2


# --- sair -------------------------------------------------------------------------------------


async def test_leave_and_return(client, revoked):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana)
    await set_member(c["id"], bia, role="moderator")
    r = await leave(client, bia, c["id"])
    assert r.status_code == 200 and r.json() == {"status": "none", "role": None}
    assert bia["id"] not in await rows(c["id"])
    assert revoked == [(bia["id"], c["id"])]
    assert (await leave(client, bia, c["id"])).status_code == 200  # publica: idempotente
    # Volta como membro comum: o papel antigo nao sobrevive.
    assert (await join(client, bia, c["id"])).json() == {"status": "active", "role": "member"}


async def test_leave_cancels_a_pending_request(client):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana, join_policy="approval")
    await join(client, bia, c["id"])
    assert (await leave(client, bia, c["id"])).status_code == 200
    assert bia["id"] not in await rows(c["id"])


async def test_leave_private_loses_access(client):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana, visibility="private")
    await set_member(c["id"], bia)
    assert (await leave(client, bia, c["id"])).status_code == 200
    assert (await leave(client, bia, c["id"])).json() == NOT_FOUND
    assert (await join(client, bia, c["id"])).json() == NOT_FOUND


@pytest.mark.parametrize("how", ["leave", "remove", "ban"])
async def test_losing_membership_drops_private_channel_access(client, how):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana)
    other = await created(client, ana, name="Outra turma")
    channels = []
    async with SessionLocal() as s:
        for cid in (c["id"], other["id"]):
            s.add(
                CommunityMember(
                    community_id=UUID(cid), user_id=UUID(bia["id"]), role="member", status="active"
                )
            )
            ch = Channel(community_id=UUID(cid), name="S", name_key="s", visibility="private")
            s.add(ch)
            await s.flush()
            s.add(ChannelMember(channel_id=ch.id, user_id=UUID(bia["id"])))
            channels.append(ch.id)
        await s.commit()
    r = {
        "leave": lambda: leave(client, bia, c["id"]),
        "remove": lambda: remove(client, ana, c["id"], bia),
        "ban": lambda: ban(client, ana, c["id"], bia),
    }[how]()
    assert (await r).status_code == 200
    async with SessionLocal() as s:
        left = (await s.scalars(select(ChannelMember.channel_id))).all()
    assert left == [channels[1]]  # so os canais desta comunidade


# --- papeis -----------------------------------------------------------------------------------


async def test_admin_promotes_and_demotes(client):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana)
    await join(client, bia, c["id"])
    for role in ("moderator", "admin", "admin", "member"):
        r = await set_role(client, ana, c["id"], bia, role)
        assert r.status_code == 200 and r.json() == {"status": "active", "role": role}
        assert (await rows(c["id"]))[bia["id"]] == ("active", role)


async def test_role_escalation_is_403(client):
    ana, mod, mod2, bia, caio = await users(client, "ana", "mod", "mod2", "bia", "caio")
    c = await created(client, ana)
    for who, role in ((mod, "moderator"), (mod2, "moderator"), (bia, "member"), (caio, "member")):
        await set_member(c["id"], who, role=role)
    before = await rows(c["id"])
    for actor in (bia, mod):
        for target in (ana, mod, mod2, bia, caio):
            for role in ("admin", "moderator", "member"):
                r = await set_role(client, actor, c["id"], target, role)
                assert r.status_code == 403, r.text
    for action in (remove, ban):
        for target in (ana, mod, mod2, caio):
            assert (await action(client, bia, c["id"], target)).status_code == 403
        for target in (ana, mod2):
            assert (await action(client, mod, c["id"], target)).status_code == 403
    assert (await unban(client, mod, c["id"], caio)).status_code == 403
    assert await rows(c["id"]) == before


@pytest.mark.parametrize("body", [{"role": "owner"}, {"role": None}, {}, {"role": "admin", "x": 1}])
async def test_invalid_role_is_422(client, body):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana)
    await join(client, bia, c["id"])
    r = await call(client, ana, "PUT", c["id"], f"/members/{bia['id']}/role", body)
    assert r.status_code == 422


async def test_nobody_acts_on_themselves(client):
    ana, bia, mod = await users(client, "ana", "bia", "mod")
    c = await created(client, ana)
    await set_member(c["id"], bia, role="admin")
    await set_member(c["id"], mod, role="moderator")
    before = await rows(c["id"])
    for role in ("admin", "moderator", "member"):
        assert (await set_role(client, ana, c["id"], ana, role)).status_code == 422
    for who in (ana, mod):
        assert (await remove(client, who, c["id"], who)).status_code == 422
        assert (await ban(client, who, c["id"], who)).status_code == 422
    assert await rows(c["id"]) == before


async def test_role_and_removal_only_reach_active_members(client):
    ana, bia, caio = await users(client, "ana", "bia", "caio")
    c = await created(client, ana, join_policy="approval")
    await join(client, bia, c["id"])
    await set_member(c["id"], caio, status="banned")
    before = await rows(c["id"])
    for target in (bia, caio, {"id": uuid4()}):
        assert (await set_role(client, ana, c["id"], target, "admin")).status_code == 404
        assert (await remove(client, ana, c["id"], target)).status_code == 404
    assert await rows(c["id"]) == before


# --- ultimo administrador ---------------------------------------------------------------------


async def test_last_admin_is_kept_by_every_path(client):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana)
    await set_member(c["id"], bia, role="moderator")
    for r in (
        await set_role(client, ana, c["id"], ana, "member"),
        await remove(client, ana, c["id"], ana),
        await ban(client, ana, c["id"], ana),
        await leave(client, ana, c["id"]),
    ):
        assert r.status_code == 409 and r.json() == LAST_ADMIN
    # Admin banido ou pendente nao conta como administrador.
    await set_member(c["id"], bia, status="banned", role="admin")
    assert (await leave(client, ana, c["id"])).status_code == 409
    await set_member(c["id"], bia, role="admin")
    assert (await leave(client, ana, c["id"])).status_code == 200
    assert (await leave(client, bia, c["id"])).status_code == 409


async def admins(cid) -> int:
    return sum(v == ("active", "admin") for v in (await rows(cid)).values())


async def test_two_admins_demoting_each_other_leave_one(client, slow_commit):  # noqa: F811
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana)
    await set_member(c["id"], bia, role="admin")
    results = await asyncio.gather(
        set_role(client, ana, c["id"], bia, "member"), set_role(client, bia, c["id"], ana, "member")
    )
    assert sorted(r.status_code for r in results) == [200, 403], [r.text for r in results]
    assert await admins(c["id"]) == 1


@pytest.mark.parametrize("action", [remove, ban])
async def test_two_admins_expelling_each_other_leave_one(client, slow_commit, action):  # noqa: F811
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana)
    await set_member(c["id"], bia, role="admin")
    results = await asyncio.gather(
        action(client, ana, c["id"], bia), action(client, bia, c["id"], ana)
    )
    codes = sorted(r.status_code for r in results)
    # Removido ainda ve a publica (403); banido nao ve mais nada (404).
    assert codes == [200, 403 if action is remove else 404], [r.text for r in results]
    assert await admins(c["id"]) == 1


async def test_two_admins_leaving_together_leave_one(client, slow_commit):  # noqa: F811
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana)
    await set_member(c["id"], bia, role="admin")
    results = await asyncio.gather(leave(client, ana, c["id"]), leave(client, bia, c["id"]))
    assert sorted(r.status_code for r in results) == [200, 409], [r.text for r in results]
    assert await admins(c["id"]) == 1


async def wait_until_blocked() -> None:
    """Espera uma sessao do banco de teste ficar parada numa trava."""
    for _ in range(100):
        async with SessionLocal() as s:
            n = await s.scalar(
                text(
                    "SELECT count(*) FROM pg_stat_activity"
                    " WHERE datname = current_database() AND wait_event_type = 'Lock'"
                )
            )
        if n:
            return
        await asyncio.sleep(0.02)
    raise AssertionError("ninguem ficou esperando a trava")


@pytest.mark.parametrize("op", ["patch", "delete"])
async def test_edit_and_delete_reread_the_role_after_the_lock(client, op):
    """O admin e rebaixado enquanto a edicao dele espera a trava da comunidade: 403."""
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana)
    cid = UUID(c["id"])
    await set_member(c["id"], bia, role="admin")

    async def act():
        async with SessionLocal() as s:
            actor = await s.get(User, UUID(bia["id"]))
            if op == "patch":
                await service.update_community(s, actor, cid, CommunityUpdate(name="Tomada"))
            else:
                await service.delete_community(s, actor, cid)
            await s.commit()

    async with SessionLocal() as s:
        actor = await s.get(User, UUID(ana["id"]))
        await members.change_role(s, actor, cid, UUID(bia["id"]), "member")
        task = asyncio.create_task(act())
        await wait_until_blocked()
        await s.commit()
    with pytest.raises(HTTPException) as err:
        await task
    assert err.value.status_code == 403
    assert (await detail(client, ana, c["id"])).json()["name"] == c["name"]


# --- remover e banir --------------------------------------------------------------------------


@pytest.mark.parametrize(
    "actor_role,target_role",
    [("moderator", "member"), ("admin", "member"), ("admin", "moderator"), ("admin", "admin")],
)
async def test_removed_returns_and_banned_does_not(client, revoked, actor_role, target_role):
    ana, actor, bia = await users(client, "ana", "actor", "bia")
    c = await created(client, ana)
    await set_member(c["id"], actor, role=actor_role)
    await set_member(c["id"], bia, role=target_role)
    r = await remove(client, actor, c["id"], bia)
    assert r.status_code == 200 and r.json() == {"status": "none", "role": None}
    assert (await join(client, bia, c["id"])).json() == {"status": "active", "role": "member"}
    await set_member(c["id"], bia, role=target_role)
    r = await ban(client, actor, c["id"], bia)
    assert r.status_code == 200 and r.json() == {"status": "banned", "role": None}
    assert revoked == [(bia["id"], c["id"])] * 2
    assert (await rows(c["id"]))[bia["id"]] == ("banned", "member")  # o papel nao sobrevive
    assert (await join(client, bia, c["id"])).json() == NOT_FOUND
    assert (await detail(client, bia, c["id"])).json() == NOT_FOUND
    assert (await ban(client, actor, c["id"], bia)).status_code == 200  # idempotente


async def test_ban_pending_request_but_not_a_stranger(client):
    ana, bia, caio = await users(client, "ana", "bia", "caio")
    c = await created(client, ana, join_policy="approval")
    await join(client, bia, c["id"])
    assert (await ban(client, ana, c["id"], bia)).status_code == 200
    assert (await answer(client, ana, c["id"], bia)).status_code == 404  # banido nao e aprovado
    assert (await ban(client, ana, c["id"], caio)).status_code == 404
    assert (await rows(c["id"])).keys() == {ana["id"], bia["id"]}


async def test_only_admin_unbans(client):
    ana, mod, bia = await users(client, "ana", "mod", "bia")
    c = await created(client, ana)
    await set_member(c["id"], mod, role="moderator")
    await set_member(c["id"], bia, status="banned")
    assert (await unban(client, mod, c["id"], bia)).status_code == 403
    assert (await unban(client, ana, c["id"], mod)).status_code == 404  # nao esta banido
    assert (await rows(c["id"]))[mod["id"]] == ("active", "moderator")
    r = await unban(client, ana, c["id"], bia)
    assert r.status_code == 200 and r.json() == {"status": "none", "role": None}
    assert bia["id"] not in await rows(c["id"])
    assert (await join(client, bia, c["id"])).json()["status"] == "active"


async def test_blocking_the_moderation_does_not_protect_from_it(client):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana)
    await join(client, bia, c["id"])
    await client.put(f"/blocks/{ana['id']}", headers=auth(bia))
    assert (await ban(client, ana, c["id"], bia)).status_code == 200


async def test_activate_member_refuses_banned(client):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana, visibility="private")
    await set_member(c["id"], bia, status="banned")
    async with SessionLocal() as s:
        with pytest.raises(HTTPException) as err:
            await members.activate_member(s, UUID(c["id"]), UUID(bia["id"]))
    assert err.value.status_code == 404


# --- lista de membros -------------------------------------------------------------------------


async def test_member_list_shows_only_allowed_fields_and_active_members(client):
    ana, bia, caio, duda = await users(client, "ana", "bia", "caio", "duda")
    c = await created(client, ana)
    await join(client, bia, c["id"])
    await set_member(c["id"], caio, status="pending")
    await set_member(c["id"], duda, status="banned")
    visitor = await make_user(client, "eva")
    for who in (ana, bia, caio, visitor):
        r = await call(client, who, "GET", c["id"], "/members")
        assert r.status_code == 200
        page = r.json()
        assert set(page) == {"items", "next_cursor"} and page["next_cursor"] is None
        assert [(m["username"], m["role"]) for m in page["items"]] == [
            ("ana", "admin"),
            ("bia", "member"),
        ]
        assert set(page["items"][0]) == MEMBER_FIELDS
        assert "example.com" not in r.text and ADULT not in r.text


async def test_member_list_hides_blocked_in_both_directions(client):
    ana, bia, caio = await users(client, "ana", "bia", "caio")
    c = await created(client, ana)
    await join(client, bia, c["id"])
    await join(client, caio, c["id"])
    async with SessionLocal() as s:
        s.add(Block(blocker_id=UUID(bia["id"]), blocked_id=UUID(caio["id"])))
        await s.commit()

    async def names(who):
        page = (await call(client, who, "GET", c["id"], "/members")).json()
        return [m["username"] for m in page["items"]]

    assert await names(bia) == ["ana", "bia"]
    assert await names(caio) == ["ana", "caio"]
    assert await names(ana) == ["ana", "bia", "caio"]


async def test_member_list_avatar_follows_profile_rules(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")  # perfil privado
    c = await created(client, ana)
    await join(client, bia, c["id"])
    photo = {}
    for who in (ana, bia):
        photo[who["id"]] = await upload(client, who)
        r = await client.put("/me/avatar", json={"file_id": photo[who["id"]]}, headers=auth(who))
        assert r.status_code == 200

    async def avatars(who):
        page = (await call(client, who, "GET", c["id"], "/members")).json()
        return [m["avatar_file_id"] for m in page["items"]]

    assert await avatars(ana) == [photo[ana["id"]], None]
    assert await avatars(bia) == [photo[ana["id"]], photo[bia["id"]]]


async def test_member_list_paginates_without_n_plus_one(client):
    ana = await make_user(client, "ana")
    c = await created(client, ana)
    await joined_at(c["id"], ana, -1)
    few, _ = await count_queries(call(client, ana, "GET", c["id"], "/members"))
    expected = [ana["id"], *(await fill_members(c["id"], 44))]
    many, _ = await count_queries(call(client, ana, "GET", c["id"], "/members"))
    assert few == many
    seen, path = [], "/members"
    while True:
        page = (await call(client, ana, "GET", c["id"], path)).json()
        assert len(page["items"]) <= 20
        seen += ids(page["items"])
        if page["next_cursor"] is None:
            break
        path = f"/members?cursor={page['next_cursor']}"
    assert seen == expected
    assert (await call(client, ana, "GET", c["id"], "/members?cursor=lixo")).status_code == 422


# --- virar menor restrito ---------------------------------------------------------------------


async def become_minor(client, who, birth_date=MINOR):
    r = await client.patch("/me", json={"birth_date": birth_date}, headers=auth(who))
    assert r.status_code == 200, r.text


async def deleted(cid) -> bool:
    async with SessionLocal() as s:
        return (await s.get(Community, UUID(cid))).deleted_at is not None


@pytest.mark.parametrize("birth_date", [MINOR, None])
async def test_becoming_minor_leaves_public_and_keeps_private(client, revoked, birth_date):
    ana, bia, caio = await users(client, "ana", "bia", "caio")
    public = await created(client, ana)
    asked = await created(client, ana, join_policy="approval")
    banned = await created(client, ana)
    private = await created(client, ana, visibility="private")
    own_private = await created(client, bia, visibility="private")
    reset_all()  # so 5 criacoes por minuto
    invited = await created(client, ana)
    await join(client, bia, public["id"])
    await join(client, bia, asked["id"])
    await set_member(banned["id"], bia, status="banned")
    await set_member(private["id"], bia, role="moderator")
    async with SessionLocal() as s:
        for cid, invitee, status in (
            (invited["id"], bia, "pending"),
            (invited["id"], caio, "pending"),
            (public["id"], bia, "accepted"),
            (private["id"], bia, "pending"),
        ):
            s.add(
                Invitation(
                    community_id=UUID(cid),
                    inviter_id=UUID(ana["id"]),
                    invitee_id=UUID(invitee["id"]),
                    status=status,
                )
            )
        await s.commit()

    await become_minor(client, bia, birth_date)

    assert bia["id"] not in await rows(public["id"])
    assert bia["id"] not in await rows(asked["id"])
    assert (await rows(banned["id"]))[bia["id"]][0] == "banned"  # o banimento nao se apaga
    assert (await rows(private["id"]))[bia["id"]] == ("active", "moderator")
    assert (await rows(own_private["id"]))[bia["id"]] == ("active", "admin")
    assert set(ids((await mine(client, bia))["items"])) == {private["id"], own_private["id"]}
    assert (public["id"] in {c for _, c in revoked}) and private["id"] not in str(revoked)
    async with SessionLocal() as s:
        found = {
            (str(i.community_id), str(i.invitee_id)): (i.status, i.responded_at is not None)
            for i in await s.scalars(select(Invitation))
        }
    assert found == {
        (invited["id"], bia["id"]): ("revoked", True),
        (invited["id"], caio["id"]): ("pending", False),
        (public["id"], bia["id"]): ("accepted", False),
        (private["id"], bia["id"]): ("pending", False),
    }
    # Voltar a ser adulto permite entrar de novo, sem papel antigo.
    await become_minor(client, bia, ADULT)
    assert (await join(client, bia, public["id"])).json()["role"] == "member"


async def test_oldest_adult_moderator_takes_over(client):
    ana, old, mod1, mod2, kid = await users(client, "ana", "old", "mod1", "mod2", "kid")
    c = await created(client, ana)
    for i, (who, role) in enumerate(
        ((kid, "moderator"), (old, "member"), (mod2, "moderator"), (mod1, "moderator"))
    ):
        await set_member(c["id"], who, role=role)
        await joined_at(c["id"], who, i)
    # Vinculo antigo de um menor em publica (nao deveria existir) nunca vira sucessor.
    async with SessionLocal() as s:
        await s.execute(
            update(User).where(User.id == UUID(kid["id"])).values(birth_date=date(2015, 1, 1))
        )
        await s.commit()
    await become_minor(client, ana)
    found = await rows(c["id"])
    assert ana["id"] not in found
    assert found[mod2["id"]] == ("active", "admin")  # o moderador mais antigo
    assert found[mod1["id"]][1] == "moderator" and found[old["id"]][1] == "member"
    assert not await deleted(c["id"])


async def test_oldest_member_takes_over_when_there_is_no_moderator(client):
    ana, bia, caio = await users(client, "ana", "bia", "caio")
    c = await created(client, ana)
    for who, minutes in ((bia, 5), (caio, 1)):
        await set_member(c["id"], who)
        await joined_at(c["id"], who, minutes)
    await become_minor(client, ana)
    assert await rows(c["id"]) == {
        bia["id"]: ("active", "member"),
        caio["id"]: ("active", "admin"),
    }


async def test_no_successor_deletes_the_community(client):
    ana, bia, caio = await users(client, "ana", "bia", "caio")
    c = await created(client, ana)
    await set_member(c["id"], bia, status="pending", role="moderator")
    await set_member(c["id"], caio, status="banned", role="moderator")
    await become_minor(client, ana)
    assert await deleted(c["id"])
    assert (await detail(client, bia, c["id"])).json() == NOT_FOUND


async def test_other_admin_means_no_promotion(client):
    ana, bia, mod = await users(client, "ana", "bia", "mod")
    c = await created(client, ana)
    await set_member(c["id"], bia, role="admin")
    await set_member(c["id"], mod, role="moderator")
    await become_minor(client, ana)
    assert await rows(c["id"]) == {
        bia["id"]: ("active", "admin"),
        mod["id"]: ("active", "moderator"),
    }


async def test_losing_username_keeps_membership(client):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana)
    await join(client, bia, c["id"])
    r = await client.patch("/me", json={"username": None}, headers=auth(bia))
    assert r.status_code == 200
    assert (await rows(c["id"]))[bia["id"]] == ("active", "member")


async def test_rejected_patch_does_not_leave_communities(client):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana)
    await join(client, bia, c["id"])
    r = await client.patch("/me", json={"birth_date": MINOR, "username": "ana"}, headers=auth(bia))
    assert r.status_code == 409
    assert (await rows(c["id"]))[bia["id"]] == ("active", "member")


async def public_memberships_of(who) -> int:
    async with SessionLocal() as s:
        return await s.scalar(
            select(func.count())
            .select_from(CommunityMember)
            .join(Community, Community.id == CommunityMember.community_id)
            .where(
                CommunityMember.user_id == UUID(who["id"]),
                Community.visibility == "public",
                Community.deleted_at.is_(None),
            )
        )


@pytest.mark.parametrize("op", ["create", "join", "request", "approve"])
async def test_entering_public_waits_for_who_is_becoming_minor(client, op):
    """`PATCH /me` ja mudou a data e ainda nao confirmou: quem entra espera e e recusado."""
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana, join_policy="open" if op == "join" else "approval")
    if op == "approve":
        await join(client, bia, c["id"])

    async def act():
        async with SessionLocal() as s:
            user = await s.get(User, UUID(bia["id"]))
            if op == "create":
                data = CommunityIn(
                    name="Turma", category="enem", visibility="public", join_policy="open"
                )
                await service.create_community(s, user, data)
            elif op == "approve":
                actor = await s.get(User, UUID(ana["id"]))
                await members.answer_request(s, actor, UUID(c["id"]), user.id, accept=True)
            else:
                await members.join(s, user, UUID(c["id"]))
            await s.commit()

    async with SessionLocal() as s:
        await service.lock_user_communities(s, UUID(bia["id"]))
        user = await s.get(User, UUID(bia["id"]))
        user.birth_date = date(2015, 1, 1)
        await members.leave_public_communities(s, user)
        task = asyncio.create_task(act())
        await wait_until_blocked()
        await s.commit()
    with pytest.raises(HTTPException) as err:
        await task
    assert err.value.status_code == (403 if op == "create" else 404)
    assert await public_memberships_of(bia) == 0


@pytest.mark.parametrize("op", ["create", "join"])
async def test_becoming_minor_while_entering_public(client, slow_commit, op):  # noqa: F811
    """Pelas rotas, com as duas ordens possiveis: nunca sobra menor em publica."""
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana)
    enter = [create(client, bia) if op == "create" else join(client, bia, c["id"])]
    patch = client.patch("/me", json={"birth_date": MINOR}, headers=auth(bia))
    r, patched = await asyncio.gather(*enter, patch)
    assert patched.status_code == 200, patched.text
    assert r.status_code in (200, 403, 404), r.text
    assert await public_memberships_of(bia) == 0


async def test_two_admins_becoming_minors_together(client, slow_commit):  # noqa: F811
    ana, bia = await users(client, "ana", "bia")
    c1 = await created(client, ana)
    c2 = await created(client, bia)
    await set_member(c1["id"], bia)
    await set_member(c2["id"], ana)
    reset_all()
    await asyncio.gather(become_minor(client, ana), become_minor(client, bia))
    for c in (c1, c2):
        assert await rows(c["id"]) == {} and await deleted(c["id"])
