"""Convites por `username`, resposta, revogacao e a lista de banidos."""

import asyncio
from datetime import date, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import insert, select

from estudos.core.db import SessionLocal
from estudos.core.ratelimit import reset_all
from estudos.modules.communities import members, service
from estudos.modules.communities.models import Community, CommunityMember, Invitation
from estudos.modules.users.models import User
from tests.conftest import auth
from tests.test_communities import (
    NOT_FOUND,
    WHEN,
    created,
    seed,
    set_member,
    slow_commit,  # noqa: F401  (fixture)
)
from tests.test_community_members import (
    answer,
    ban,
    become_minor,
    call,
    fill_members,
    fill_users,
    join,
    leave,
    remove,
    rows,
    set_role,
    unban,
    users,
    wait_until_blocked,
)
from tests.test_follows import MINOR, make_user

GONE = {"detail": "Convite nao encontrado"}
ANSWERED = {"detail": "Este convite ja foi respondido"}


async def invite(client, who, cid, username):
    return await call(client, who, "POST", cid, "/invitations", {"username": username})


async def invited(client, who, cid, username) -> str:
    r = await invite(client, who, cid, username)
    assert r.status_code == 200, r.text
    return r.json()["id"]


async def respond(client, who, invitation_id, accept=True):
    return await client.put(
        f"/invitations/{invitation_id}", json={"accept": accept}, headers=auth(who)
    )


async def revoke(client, who, invitation_id):
    return await client.delete(f"/invitations/{invitation_id}", headers=auth(who))


async def inbox(client, who) -> list[dict]:
    r = await client.get("/invitations", headers=auth(who))
    assert r.status_code == 200, r.text
    return r.json()


async def statuses(cid) -> list[str]:
    async with SessionLocal() as s:
        query = select(Invitation.status).where(Invitation.community_id == UUID(cid))
        return sorted(await s.scalars(query))


async def add_invitation(cid, inviter, invitee) -> str:
    """Grava um convite pendente direto no banco, mesmo que a API o recusasse."""
    async with SessionLocal() as s:
        row = Invitation(
            community_id=UUID(cid),
            inviter_id=UUID(inviter["id"]),
            invitee_id=UUID(invitee["id"]),
            status="pending",
        )
        s.add(row)
        await s.commit()
        return str(row.id)


async def block(client, who, target):
    r = await client.put(f"/blocks/{target['id']}", headers=auth(who))
    assert r.status_code == 204, r.text


# --- convidar ---------------------------------------------------------------------------------


@pytest.mark.parametrize("typed", ["bia", "  BiA "])
async def test_invite_accept_and_fields(client, typed):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana, visibility="private", name="Turma B")
    r = await invite(client, ana, c["id"], typed)
    assert r.status_code == 200, r.text
    assert set(r.json()) == {"id", "community_id", "username", "created_at"}
    assert (r.json()["community_id"], r.json()["username"]) == (c["id"], "bia")
    [item] = await inbox(client, bia)
    assert item == {
        "id": r.json()["id"],
        "community_id": c["id"],
        "community_name": "Turma B",
        "inviter_username": "ana",
        "created_at": r.json()["created_at"],
    }
    assert await inbox(client, ana) == []
    assert bia["id"] not in await rows(c["id"])  # o aceite e sempre explicito

    r = await respond(client, bia, item["id"])
    assert r.status_code == 200 and r.json() == {"status": "active", "role": "member"}
    assert (await rows(c["id"]))[bia["id"]] == ("active", "member")
    assert await inbox(client, bia) == [] and await statuses(c["id"]) == ["accepted"]
    r = await respond(client, bia, item["id"])
    assert r.status_code == 409 and r.json() == ANSWERED


async def test_decline_creates_no_membership_and_allows_a_new_invite(client):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana, visibility="private")
    first = await invited(client, ana, c["id"], "bia")
    r = await respond(client, bia, first, accept=False)
    assert r.status_code == 200 and r.json() == {"status": "none", "role": None}
    assert bia["id"] not in await rows(c["id"]) and await inbox(client, bia) == []
    r = await respond(client, bia, first)
    assert r.status_code == 409 and r.json() == ANSWERED
    assert await invited(client, ana, c["id"], "bia") != first
    assert await statuses(c["id"]) == ["declined", "pending"]


async def test_refused_targets_are_the_same_404(client):
    ana, member, banned, blocked, blocker = await users(
        client, "ana", "member", "banned", "blocked", "blocker"
    )
    await make_user(client, "kid", birth_date=MINOR)
    await make_user(client, "nodate", birth_date=None)
    await make_user(client, None)
    c = await created(client, ana)
    await set_member(c["id"], member)
    await set_member(c["id"], banned, status="banned", role="admin")
    await block(client, ana, blocked)
    await block(client, blocker, ana)
    reset_all()
    for name in (
        "ninguem", "member", "banned", "blocked", "blocker", "kid", "nodate", "ana",
        "", "a", "com espaco", "x" * 31, "bia\x00", "@member", "é_acento",
    ):  # fmt: skip
        r = await invite(client, ana, c["id"], name)
        assert r.status_code == 404 and r.json() == NOT_FOUND, (name, r.text)
    # Quem nem ve a comunidade recebe exatamente a mesma resposta.
    [hidden] = await seed(visibility="private")
    assert (await invite(client, ana, hidden, "member")).json() == NOT_FOUND
    assert await statuses(c["id"]) == []


@pytest.mark.parametrize("body", [{}, {"username": None}, {"username": 3}])
async def test_body_without_username_is_422(client, body):
    ana = await make_user(client, "ana")
    c = await created(client, ana)
    r = await call(client, ana, "POST", c["id"], "/invitations", body)
    assert r.status_code == 422


async def test_only_moderation_invites(client):
    ana, mod, bia, visitor, _ = await users(client, "ana", "mod", "bia", "visitor", "caio")
    c = await created(client, ana)
    await set_member(c["id"], mod, role="moderator")
    await set_member(c["id"], bia)
    for who in (bia, visitor):  # a resposta nao depende do alvo
        answers = [await invite(client, who, c["id"], name) for name in ("caio", "ninguem", "a")]
        assert {r.status_code for r in answers} == {403}
        assert len({r.text for r in answers}) == 1
    assert (await invite(client, mod, c["id"], "caio")).status_code == 200


async def test_repeated_invite_returns_the_pending_one(client):
    ana, mod, _ = await users(client, "ana", "mod", "bia")
    c = await created(client, ana)
    await set_member(c["id"], mod, role="moderator")
    first = await invited(client, ana, c["id"], "bia")
    assert await invited(client, ana, c["id"], "bia") == first
    assert await invited(client, mod, c["id"], "bia") == first
    assert await statuses(c["id"]) == ["pending"]


async def test_three_simultaneous_invites_make_one_row(client, slow_commit):  # noqa: F811
    ana, _ = await users(client, "ana", "bia")
    c = await created(client, ana)
    results = await asyncio.gather(*[invite(client, ana, c["id"], "bia") for _ in range(3)])
    assert [r.status_code for r in results] == [200] * 3, [r.text for r in results]
    assert len({r.json()["id"] for r in results}) == 1
    assert await statuses(c["id"]) == ["pending"]


async def _fill_invitations(cid, inviter, n):
    new = await fill_users(n)
    async with SessionLocal() as s:
        await s.execute(
            insert(Invitation),
            [
                {
                    "community_id": UUID(cid),
                    "inviter_id": UUID(inviter["id"]),
                    "invitee_id": u,
                    "status": "pending",
                }
                for u in new
            ],
        )
        await s.commit()


async def test_pending_invites_limit(client, slow_commit):  # noqa: F811
    ana, _, _ = await users(client, "ana", "bia", "caio")
    c = await created(client, ana)
    await _fill_invitations(c["id"], ana, 99)
    results = await asyncio.gather(*[invite(client, ana, c["id"], n) for n in ("bia", "caio")])
    assert sorted(r.status_code for r in results) == [200, 409], [r.text for r in results]
    ok = next(r.json() for r in results if r.status_code == 200)
    assert await invited(client, ana, c["id"], ok["username"]) == ok["id"]  # repetir ainda vale
    assert (await revoke(client, ana, ok["id"])).status_code == 204
    for name in ("bia", "caio"):
        expected = 200 if name == "bia" else 409
        assert (await invite(client, ana, c["id"], name)).status_code == expected


async def test_invite_is_rate_limited(client):
    ana = await make_user(client, "ana")
    c = await created(client, ana)
    codes = [(await invite(client, ana, c["id"], "ninguem")).status_code for _ in range(21)]
    assert codes == [404] * 20 + [429]


# --- responder --------------------------------------------------------------------------------


async def test_two_simultaneous_accepts(client, slow_commit):  # noqa: F811
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana, visibility="private")
    i = await invited(client, ana, c["id"], "bia")
    results = await asyncio.gather(respond(client, bia, i), respond(client, bia, i))
    assert sorted(r.status_code for r in results) == [200, 409], [r.text for r in results]
    assert (await rows(c["id"]))[bia["id"]] == ("active", "member")


async def test_accept_respects_membership_limit(client):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana)
    i = await invited(client, ana, c["id"], "bia")
    [first, *_] = await seed(50, member=bia)
    assert (await respond(client, bia, i)).status_code == 409
    assert [x["id"] for x in await inbox(client, bia)] == [i]  # continua pendente
    assert (await call(client, bia, "DELETE", first, "/membership")).status_code == 200
    assert (await respond(client, bia, i)).status_code == 200


async def _assert_unavailable(client, who, invitation_id):
    assert await inbox(client, who) == []
    for accept in (True, False):
        r = await respond(client, who, invitation_id, accept)
        assert r.status_code == 404 and r.json() == GONE, r.text


async def test_deleted_community_invite_is_gone(client):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana)
    i = await invited(client, ana, c["id"], "bia")
    r = await client.delete(f"/communities/{c['id']}", headers=auth(ana))
    assert r.status_code == 204
    await _assert_unavailable(client, bia, i)
    r = await revoke(client, ana, i)
    assert r.status_code == 404 and r.json() == GONE
    assert (await invite(client, ana, c["id"], "bia")).json() == NOT_FOUND


@pytest.mark.parametrize("by_invitee", [True, False])
async def test_blocked_after_the_invite_cannot_accept(client, by_invitee):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana, visibility="private")
    i = await invited(client, ana, c["id"], "bia")
    await (block(client, bia, ana) if by_invitee else block(client, ana, bia))
    await _assert_unavailable(client, bia, i)
    assert bia["id"] not in await rows(c["id"])


async def test_banned_with_pending_invite_cannot_accept(client):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana, join_policy="approval")
    await join(client, bia, c["id"])
    i = await invited(client, ana, c["id"], "bia")  # quem pediu tambem pode ser convidado
    assert (await ban(client, ana, c["id"], bia)).status_code == 200
    await _assert_unavailable(client, bia, i)
    assert (await rows(c["id"]))[bia["id"]][0] == "banned"


async def test_accept_turns_own_request_into_membership(client):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana, join_policy="approval")
    await join(client, bia, c["id"])
    i = await invited(client, ana, c["id"], "bia")
    assert (await respond(client, bia, i)).json() == {"status": "active", "role": "member"}


async def test_entering_another_way_closes_the_invite(client):
    """Senao quem fosse removido depois voltaria sozinho com o convite antigo."""
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana, join_policy="approval")
    i = await invited(client, ana, c["id"], "bia")
    await join(client, bia, c["id"])
    assert (await answer(client, ana, c["id"], bia)).status_code == 200
    assert await statuses(c["id"]) == ["accepted"] and await inbox(client, bia) == []
    assert (await remove(client, ana, c["id"], bia)).status_code == 200
    assert (await respond(client, bia, i)).status_code == 409
    assert bia["id"] not in await rows(c["id"])


async def test_losing_username_hides_public_invite_only(client):
    ana, bia = await users(client, "ana", "bia")
    public = await created(client, ana)
    private = await created(client, ana, visibility="private")
    i = await invited(client, ana, public["id"], "bia")
    j = await invited(client, ana, private["id"], "bia")
    r = await client.patch("/me", json={"username": None}, headers=auth(bia))
    assert r.status_code == 200
    assert [x["id"] for x in await inbox(client, bia)] == [j]
    assert (await respond(client, bia, i)).json() == GONE
    assert (await respond(client, bia, j)).status_code == 200


# --- quem convidou perdeu o poder ou foi bloqueado --------------------------------------------


async def status_of(invitation_id) -> str:
    async with SessionLocal() as s:
        return (await s.get(Invitation, UUID(invitation_id))).status


async def _private_with_mods(client):
    """Privada de ana com dois moderadores; bia e a convidada."""
    ana, m1, m2, bia = await users(client, "ana", "mod1", "mod2", "bia")
    c = await created(client, ana, visibility="private")
    for mod in (m1, m2):
        await set_member(c["id"], mod, role="moderator")
    return ana, m1, m2, bia, c["id"]


async def _lose_power(client, how, admin, mod, cid):
    r = await {
        "demoted": lambda: set_role(client, admin, cid, mod, "member"),
        "removed": lambda: remove(client, admin, cid, mod),
        "banned": lambda: ban(client, admin, cid, mod),
        "left": lambda: leave(client, mod, cid),
    }[how]()
    assert r.status_code == 200, r.text


LOSSES = ["demoted", "removed", "banned", "left"]


@pytest.mark.parametrize("by_invitee", [True, False])
async def test_new_invite_replaces_the_one_of_a_blocked_inviter(client, by_invitee):
    ana, m1, m2, bia, cid = await _private_with_mods(client)
    old = await invited(client, m1, cid, "bia")
    await (block(client, bia, m1) if by_invitee else block(client, m1, bia))
    new = await invited(client, m2, cid, "bia")
    assert new != old and await status_of(old) == "revoked"
    assert [(x["id"], x["inviter_username"]) for x in await inbox(client, bia)] == [(new, "mod2")]
    assert (await respond(client, bia, old)).json() == GONE
    assert (await respond(client, bia, new)).status_code == 200
    assert (await rows(cid))[bia["id"]] == ("active", "member")


@pytest.mark.parametrize("how", LOSSES)
async def test_invite_is_worthless_when_the_inviter_loses_power(client, how):
    ana, m1, _, bia, cid = await _private_with_mods(client)
    i = await invited(client, m1, cid, "bia")
    await _lose_power(client, how, ana, m1, cid)
    await _assert_unavailable(client, bia, i)
    assert bia["id"] not in await rows(cid)


@pytest.mark.parametrize("how", LOSSES)
async def test_new_invite_replaces_the_one_of_a_powerless_inviter(client, how):
    ana, m1, m2, bia, cid = await _private_with_mods(client)
    old = await invited(client, m1, cid, "bia")
    await _lose_power(client, how, ana, m1, cid)
    new = await invited(client, m2, cid, "bia")
    assert new != old and await status_of(old) == "revoked"
    assert await invited(client, ana, cid, "bia") == new  # valido: repetir nao duplica
    assert await statuses(cid) == ["pending", "revoked"]
    assert (await respond(client, bia, new)).status_code == 200


async def test_invite_is_valid_again_when_the_inviter_is_promoted_back(client):
    ana, m1, _, bia, cid = await _private_with_mods(client)
    i = await invited(client, m1, cid, "bia")
    await _lose_power(client, "demoted", ana, m1, cid)
    await _assert_unavailable(client, bia, i)
    assert (await set_role(client, ana, cid, m1, "moderator")).status_code == 200
    assert [x["id"] for x in await inbox(client, bia)] == [i]
    assert (await respond(client, bia, i)).status_code == 200


@pytest.mark.parametrize("by", ["inviter", "admin"])
@pytest.mark.parametrize("how", LOSSES)
async def test_stale_invite_can_still_be_revoked(client, how, by):
    ana, m1, _, _, cid = await _private_with_mods(client)
    i = await invited(client, m1, cid, "bia")
    await _lose_power(client, how, ana, m1, cid)
    assert (await revoke(client, m1 if by == "inviter" else ana, i)).status_code == 204
    assert await status_of(i) == "revoked"


async def test_three_simultaneous_invites_replace_a_stale_one_once(client, slow_commit):  # noqa: F811
    ana, m1, m2, _, cid = await _private_with_mods(client)
    old = await invited(client, m1, cid, "bia")
    await _lose_power(client, "demoted", ana, m1, cid)
    results = await asyncio.gather(*[invite(client, m2, cid, "bia") for _ in range(3)])
    assert [r.status_code for r in results] == [200] * 3, [r.text for r in results]
    [new] = {r.json()["id"] for r in results}
    assert new != old and await statuses(cid) == ["pending", "revoked"]


async def test_replacing_a_stale_invite_at_the_limit(client):
    """Trocar um convite velho nao gasta vaga: vale mesmo com a fila cheia."""
    ana, m1, m2, _, cid = await _private_with_mods(client)
    await _fill_invitations(cid, ana, 99)
    old = await invited(client, m1, cid, "bia")
    await _lose_power(client, "demoted", ana, m1, cid)
    assert await invited(client, m2, cid, "bia") != old


async def test_dead_invites_do_not_use_up_the_limit(client):
    """Um moderador hostil que enche a fila e perde o papel nao trava a comunidade privada."""
    ana, m1, m2, _, cid = await _private_with_mods(client)
    await _fill_invitations(cid, m1, 100)
    r = await invite(client, ana, cid, "bia")
    assert r.status_code == 409  # enquanto ele modera, os convites valem e contam
    await _lose_power(client, "banned", ana, m1, cid)
    await _fill_invitations(cid, m2, 99)
    await invited(client, ana, cid, "bia")  # a centesima vaga dos que valem
    await make_user(client, "caio")
    assert (await invite(client, ana, cid, "caio")).status_code == 409


# --- convites enviados ------------------------------------------------------------------------


async def sent(client, who, cid, cursor=None):
    query = f"?cursor={cursor}" if cursor else ""
    return await call(client, who, "GET", cid, f"/invitations{query}")


async def test_sent_list_shows_pending_ones_and_who_can_revoke(client):
    ana, m1, m2, bia, cid = await _private_with_mods(client)
    caio, davi = await users(client, "caio", "davi")
    by_admin = await invited(client, ana, cid, "bia")
    by_m1 = await invited(client, m1, cid, "caio")
    declined = await invited(client, m1, cid, "davi")
    await respond(client, davi, declined, accept=False)
    [other] = await seed(visibility="private", member=ana)
    await add_invitation(other, ana, davi)

    async def view(who):
        r = await sent(client, who, cid)
        assert r.status_code == 200, r.text
        assert r.json()["next_cursor"] is None
        return r.json()["items"]

    items = await view(m1)
    assert set(items[0]) == {"id", "username", "inviter_username", "can_revoke", "created_at"}
    fields = ("id", "username", "inviter_username", "can_revoke")
    assert [tuple(i[f] for f in fields) for i in items] == [  # do mais novo ao mais antigo
        (by_m1, "caio", "mod1", True),
        (by_admin, "bia", "ana", False),
    ]
    assert [i["can_revoke"] for i in await view(ana)] == [True, True]
    assert [i["can_revoke"] for i in await view(m2)] == [False, False]
    # `can_revoke` e o que a rota de revogar aceita.
    assert (await revoke(client, m2, by_m1)).status_code == 404
    assert (await revoke(client, m1, by_admin)).status_code == 404
    assert (await revoke(client, m1, by_m1)).status_code == 204
    assert [i["id"] for i in await view(ana)] == [by_admin]


async def test_sent_list_keeps_what_the_invitee_or_a_lost_role_would_hide(client):
    """Bloqueio, nome apagado e convidador sem papel nao somem: a moderacao precisa cancelar."""
    ana, m1, _, bia, cid = await _private_with_mods(client)
    i = await invited(client, m1, cid, "bia")
    await block(client, bia, ana)
    await _lose_power(client, "demoted", ana, m1, cid)
    async with SessionLocal() as s:
        (await s.get(User, UUID(bia["id"]))).username = None
        await s.commit()
    [item] = (await sent(client, ana, cid)).json()["items"]
    assert (item["id"], item["username"], item["can_revoke"]) == (i, None, True)
    assert (await revoke(client, ana, i)).status_code == 204
    assert (await sent(client, ana, cid)).json()["items"] == []


@pytest.mark.parametrize("visibility", ["public", "private"])
async def test_only_who_can_invite_sees_the_sent_list(client, visibility):
    ana, mod, member, stranger, banned = await users(
        client, "ana", "mod", "member", "stranger", "banned"
    )
    c = await created(client, ana, visibility=visibility)
    await set_member(c["id"], mod, role="moderator")
    await set_member(c["id"], member)
    await set_member(c["id"], banned, status="banned", role="admin")
    codes = [
        (await sent(client, who, c["id"])).status_code
        for who in (ana, mod, member, stranger, banned)
    ]
    # Quem ve a publica sem ser membro sabe que ela existe: falta papel, nao visibilidade.
    assert codes == [200, 200, 403, 403 if visibility == "public" else 404, 404]


async def test_sent_list_is_paginated(client):
    ana = await make_user(client, "ana")
    c = await created(client, ana, visibility="private")
    await _fill_invitations(c["id"], ana, 25)  # todos na mesma transacao: a data empata
    first = (await sent(client, ana, c["id"])).json()
    second = (await sent(client, ana, c["id"], first["next_cursor"])).json()
    assert (len(first["items"]), len(second["items"])) == (20, 5)
    assert second["next_cursor"] is None
    assert len({i["id"] for i in first["items"] + second["items"]}) == 25
    assert (await sent(client, ana, c["id"], "lixo")).status_code == 422


# --- revogar e isolamento ---------------------------------------------------------------------


@pytest.mark.parametrize("by", ["inviter", "admin"])
async def test_revoked_invite_cannot_be_accepted(client, by):
    ana, mod, bia = await users(client, "ana", "mod", "bia")
    c = await created(client, ana, visibility="private")
    await set_member(c["id"], mod, role="moderator")
    i = await invited(client, mod, c["id"], "bia")
    r = await revoke(client, mod if by == "inviter" else ana, i)
    assert r.status_code == 204 and r.content == b""
    await _assert_unavailable(client, bia, i)
    assert await statuses(c["id"]) == ["revoked"]
    assert (await revoke(client, ana, i)).json() == GONE
    assert await invited(client, mod, c["id"], "bia") != i


async def test_accepted_invite_cannot_be_revoked(client):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana)
    i = await invited(client, ana, c["id"], "bia")
    await respond(client, bia, i)
    r = await revoke(client, ana, i)
    assert r.status_code == 404 and r.json() == GONE
    assert await statuses(c["id"]) == ["accepted"]


async def test_accept_and_revoke_together_have_one_winner(client, slow_commit):  # noqa: F811
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana, visibility="private")
    i = await invited(client, ana, c["id"], "bia")
    accepted, gone = await asyncio.gather(respond(client, bia, i), revoke(client, ana, i))
    assert (accepted.status_code, gone.status_code) in {(200, 404), (404, 204)}
    assert (bia["id"] in await rows(c["id"])) == (accepted.status_code == 200)


async def test_someone_elses_invitation_is_the_same_404(client):
    """Equivalente da matriz de rotas para `/invitations/{id}`, que nao leva a comunidade."""
    ana, bia, stranger, member, mod, banned = await users(
        client, "ana", "bia", "stranger", "member", "mod", "banned"
    )
    c = await created(client, ana)
    await set_member(c["id"], member)
    await set_member(c["id"], mod, role="moderator")
    await set_member(c["id"], banned, status="banned", role="admin")
    i = await invited(client, ana, c["id"], "bia")
    for who in (stranger, member, mod, banned):
        assert await inbox(client, who) == []
        for target in (i, uuid4()):
            for r in (
                await respond(client, who, target),
                await respond(client, who, target, accept=False),
                await revoke(client, who, target),
            ):
                assert r.status_code == 404 and r.json() == GONE, r.text
    assert (await revoke(client, bia, i)).json() == GONE  # o convidado recusa, nao revoga
    assert (await respond(client, ana, i)).json() == GONE  # quem convidou nao responde
    assert await statuses(c["id"]) == ["pending"]


async def test_invitation_routes_require_login(client):
    for method, path in (
        ("GET", "/invitations"),
        ("GET", f"/communities/{uuid4()}/invitations"),
        ("PUT", f"/invitations/{uuid4()}"),
        ("DELETE", f"/invitations/{uuid4()}"),
    ):
        r = await client.request(method, path, json={"accept": True})
        assert r.status_code == 401


# --- menores ----------------------------------------------------------------------------------


async def test_minor_enters_private_by_invite_but_not_public(client):
    ana = await make_user(client, "ana")
    kid = await make_user(client, "kid", birth_date=MINOR)
    private = await created(client, ana, visibility="private")
    public = await created(client, ana)
    assert (await invite(client, ana, public["id"], "kid")).json() == NOT_FOUND
    i = await invited(client, ana, private["id"], "kid")
    assert (await respond(client, kid, i)).status_code == 200
    # Convite antigo de publica que tenha sobrado no banco: nem aparece nem e aceito.
    old = await add_invitation(public["id"], ana, kid)
    await _assert_unavailable(client, kid, old)
    assert kid["id"] not in await rows(public["id"])


@pytest.mark.parametrize("role", ["admin", "moderator"])
async def test_minor_moderating_private_invites(client, role):
    kid = await make_user(client, "kid", birth_date=MINOR)
    await make_user(client, "friend", birth_date=MINOR)
    [private] = await seed(visibility="private")
    [public] = await seed()
    await set_member(private, kid, role=role)
    await set_member(public, kid, role=role)  # vinculo antigo: nao vale
    assert (await invite(client, kid, private, "friend")).status_code == 200
    assert (await invite(client, kid, public, "friend")).json() == NOT_FOUND


async def _public_pending_of(who) -> int:
    async with SessionLocal() as s:
        query = (
            select(Invitation.id)
            .join(Community, Community.id == Invitation.community_id)
            .where(
                Invitation.invitee_id == UUID(who["id"]),
                Invitation.status == "pending",
                Community.visibility == "public",
            )
        )
        return len((await s.scalars(query)).all())


@pytest.mark.parametrize("first", ["patch", "invite"])
async def test_becoming_minor_while_being_invited(client, slow_commit, first):  # noqa: F811
    """O pedido pendente faz `PATCH /me` travar a mesma comunidade que o convite trava."""
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana, join_policy="approval")
    await join(client, bia, c["id"])

    async def later(coro, wait):
        await asyncio.sleep(0.05 if wait else 0)
        return await coro

    patched, r = await asyncio.wait_for(
        asyncio.gather(
            later(become_minor(client, bia), first == "invite"),
            later(invite(client, ana, c["id"], "bia"), first == "patch"),
        ),
        timeout=10,
    )
    assert r.status_code in (200, 404), r.text  # conforme quem pegou a trava antes
    assert await _public_pending_of(bia) == 0


@pytest.mark.parametrize("op", ["invite", "accept"])
async def test_invite_waits_for_who_is_becoming_minor(client, op):
    """`PATCH /me` ja mudou a data e ainda nao confirmou: convite e aceite esperam e falham."""
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana)
    if op == "accept":
        i = await invited(client, ana, c["id"], "bia")
    async with SessionLocal() as s:
        await service.lock_user_communities(s, UUID(bia["id"]))
        user = await s.get(User, UUID(bia["id"]))
        user.birth_date = date(2015, 1, 1)
        await members.leave_public_communities(s, user)
        task = asyncio.create_task(
            invite(client, ana, c["id"], "bia") if op == "invite" else respond(client, bia, i)
        )
        await wait_until_blocked()
        await s.commit()
    r = await task
    assert r.status_code == 404, r.text
    assert await _public_pending_of(bia) == 0 and bia["id"] not in await rows(c["id"])


async def test_inviter_becoming_minor_and_renaming_does_not_deadlock(client):
    """Trocar o `username` trava a linha do usuario contra a FK `inviter_id`: o convite precisa
    esperar por ela ANTES de segurar a comunidade, que o `PATCH /me` ainda vai travar."""
    ana, _, other = await users(client, "ana", "bia", "other")
    c = await created(client, ana)
    await set_member(c["id"], other, role="admin")
    async with SessionLocal() as s:
        await service.lock_user_communities(s, UUID(ana["id"]))
        user = await s.get(User, UUID(ana["id"]))
        user.username, user.birth_date = "nova", date(2015, 1, 1)
        await s.flush()
        task = asyncio.create_task(invite(client, ana, c["id"], "bia"))
        await wait_until_blocked()
        await members.leave_public_communities(s, user)
        await s.commit()
    r = await task
    assert r.status_code == 404 and r.json() == NOT_FOUND, r.text
    assert await statuses(c["id"]) == []


# --- banidos ----------------------------------------------------------------------------------


@pytest.mark.parametrize("role", ["admin", "moderator"])
async def test_ban_list(client, role):
    ana, mod, bia, caio, member, asked = await users(
        client, "ana", "mod", "bia", "caio", "member", "asked"
    )
    c = await created(client, ana)
    await set_member(c["id"], mod, role=role)
    await set_member(c["id"], member)
    await set_member(c["id"], asked, status="pending")
    assert (await call(client, mod, "GET", c["id"], "/bans")).json() == []
    for who in (bia, caio):
        await join(client, who, c["id"])
        assert (await ban(client, ana, c["id"], who)).status_code == 200
    await block(client, bia, mod)  # bloquear a moderacao nao esconde o banido dela
    r = await call(client, mod, "GET", c["id"], "/bans")
    assert r.status_code == 200
    assert r.json() == [
        {"id": who["id"], "username": who["username"], "display_name": None} for who in (bia, caio)
    ]
    assert (await unban(client, ana, c["id"], bia)).status_code == 200
    r = await call(client, mod, "GET", c["id"], "/bans")
    assert [x["id"] for x in r.json()] == [caio["id"]]
    for who in (member, asked, bia):
        assert (await call(client, who, "GET", c["id"], "/bans")).status_code == 403


async def test_ban_list_is_the_100_oldest(client):
    ana = await make_user(client, "ana")
    c = await created(client, ana)
    banned = await fill_members(c["id"], 101, status="banned")
    async with SessionLocal() as s:  # o ultimo gravado passa a ser o mais antigo
        row = await s.get(CommunityMember, (UUID(c["id"]), UUID(banned[-1])))
        row.created_at = WHEN - timedelta(days=1)
        await s.commit()
    r = await call(client, ana, "GET", c["id"], "/bans")
    assert [x["id"] for x in r.json()] == [banned[-1], *banned[:99]]
