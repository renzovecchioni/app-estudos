"""Reacoes nas mensagens: reagir, desfazer, quem pode e a contagem que nao revela quem reagiu."""

import asyncio
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select

from estudos.core.db import SessionLocal
from estudos.modules.communities import events, members, policy
from estudos.modules.communities.models import CommunityMember, MessageReaction
from estudos.modules.users.models import User
from tests.conftest import auth
from tests.test_channels import new_channel
from tests.test_communities import (
    WHEN,
    created,
    set_member,
    slow_commit,  # noqa: F401  (fixture)
)
from tests.test_community_members import ban, users, wait_until_blocked
from tests.test_follows import MINOR, make_user
from tests.test_messages import (
    MESSAGE_NOT_FOUND,
    block,
    change_message,
    listed,
    room,
    sent,
)


async def react(client, who, mid, code="like"):
    return await client.put(f"/messages/{mid}/reactions/{code}", headers=auth(who))


async def unreact(client, who, mid, code="like"):
    return await client.delete(f"/messages/{mid}/reactions/{code}", headers=auth(who))


async def stored(mid) -> list[tuple[str, str]]:
    async with SessionLocal() as s:
        found = await s.execute(
            select(MessageReaction.user_id, MessageReaction.code)
            .where(MessageReaction.message_id == UUID(mid))
            .order_by(MessageReaction.code, MessageReaction.user_id)
        )
        return [(str(u), c) for u, c in found]


@pytest.fixture
def changed(monkeypatch):
    calls = []

    async def record(session, channel_id):
        assert session.in_transaction()  # na mesma transacao da escrita
        calls.append(str(channel_id))

    monkeypatch.setattr(events, "changed", record)
    return calls


# --- reagir e desfazer ------------------------------------------------------------------------


async def test_react_repeat_switch_and_remove(client, changed):
    _, chid, ana, _, bia, caio = await room(client)
    m = await sent(client, ana, chid, "oi")

    r = await react(client, bia, m["id"], "like")
    assert r.status_code == 200 and set(r.json()) == {"reactions", "my_reactions"}
    assert r.json() == {"reactions": {"like": 1}, "my_reactions": ["like"]}

    again = await react(client, bia, m["id"], "like")  # repetir: mesma contagem
    assert again.status_code == 200 and again.json() == r.json()
    assert len(await stored(m["id"])) == 1

    other = await react(client, bia, m["id"], "heart")  # outro codigo: as duas ficam
    assert other.json() == {"reactions": {"like": 1, "heart": 1}, "my_reactions": ["like", "heart"]}

    r = await react(client, caio, m["id"], "like")
    assert r.json() == {"reactions": {"like": 2, "heart": 1}, "my_reactions": ["like"]}

    r = await unreact(client, bia, m["id"], "like")
    assert r.status_code == 200
    assert r.json() == {"reactions": {"like": 1, "heart": 1}, "my_reactions": ["heart"]}
    [item] = await listed(client, ana, chid)
    assert item["reactions"] == {"like": 1, "heart": 1} and item["my_reactions"] == []
    assert len(changed) == 4  # so as escritas que mudaram algo: 3 reacoes e 1 remocao
    assert set(changed) == {chid}


@pytest.mark.parametrize("code", policy.REACTION_CODES)
async def test_every_code_works(client, code):
    _, chid, _, _, bia, _ = await room(client)
    m = await sent(client, bia, chid, "oi")
    r = await react(client, bia, m["id"], code)
    assert r.json() == {"reactions": {code: 1}, "my_reactions": [code]}
    assert (await unreact(client, bia, m["id"], code)).json() == {
        "reactions": {},
        "my_reactions": [],
    }


async def test_unreact_is_idempotent(client, changed):
    _, chid, ana, _, bia, _ = await room(client)
    m = await sent(client, ana, chid, "oi")
    await react(client, ana, m["id"], "check")
    for _ in range(2):  # nunca reagiu com esse codigo
        r = await unreact(client, bia, m["id"], "like")
        assert r.status_code == 200
        assert r.json() == {"reactions": {"check": 1}, "my_reactions": []}
    assert changed == [chid]  # so a reacao da ana: remover o que nao existe nao avisa ninguem


async def test_count_is_aggregate_and_never_says_who(client):
    _, chid, ana, mod, bia, caio = await room(client)
    m = await sent(client, ana, chid, "oi")
    responses = [await react(client, who, m["id"], "like") for who in (bia, caio, mod)]
    for r in responses:
        body = r.text
        assert set(r.json()) == {"reactions", "my_reactions"}
        assert all(isinstance(n, int) for n in r.json()["reactions"].values())
        for who in (ana, mod, bia, caio):
            assert who["id"] not in body and who["username"] not in body
    assert responses[-1].json()["reactions"] == {"like": 3}
    assert responses[0].json()["my_reactions"] == ["like"]
    # quem nao reagiu ve a mesma contagem e a propria lista vazia
    assert (await unreact(client, ana, m["id"], "like")).json() == {
        "reactions": {"like": 3},
        "my_reactions": [],
    }


async def test_author_reacts_to_own_hidden_message(client):
    """O autor le a propria mensagem oculta (policy), entao pode reagir a ela."""
    _, chid, _, _, bia, _ = await room(client)
    m = await sent(client, bia, chid, "oi")
    await change_message(m["id"], hidden_at=WHEN)
    r = await react(client, bia, m["id"], "think")
    assert r.status_code == 200 and r.json()["my_reactions"] == ["think"]


# --- codigo invalido --------------------------------------------------------------------------


@pytest.mark.parametrize(
    "code", ["💥", "Like", "LIKE", "x", "like ", "heart,like", "%00", "a" * 300]
)
async def test_invalid_code_is_422_on_both_routes(client, code):
    _, chid, _, _, bia, _ = await room(client)
    m = await sent(client, bia, chid, "oi")
    for call in (react, unreact):
        r = await call(client, bia, m["id"], code)
        assert r.status_code == 422, r.text
    assert await stored(m["id"]) == []


async def test_invalid_code_is_checked_before_the_message(client):
    """422 mesmo para uma mensagem que nao existe: a validacao nao toca o banco."""
    _, _, _, _, bia, _ = await room(client)
    for call in (react, unreact):
        assert (await call(client, bia, uuid4(), "💥")).status_code == 422
        assert (await call(client, bia, "nao-e-uuid", "like")).status_code == 422


# --- quem nao le a mensagem -------------------------------------------------------------------


@pytest.mark.parametrize("who", ["outsider", "banned", "blocked_by_author", "blocked_author"])
async def test_who_cannot_read_gets_the_uniform_404(client, who):
    ana, caio, bia = await users(client, "ana", "caio", "bia")
    c = await created(client, ana, visibility="private")
    await set_member(c["id"], caio)
    chid = (await client.get(f"/communities/{c['id']}/channels", headers=auth(ana))).json()[0]["id"]
    m = await sent(client, caio, chid, "oi")
    if who == "banned":
        await set_member(c["id"], bia, status="banned")
    elif who == "blocked_by_author":
        await set_member(c["id"], bia)
        await block(caio, bia)
    elif who == "blocked_author":
        await set_member(c["id"], bia)
        await block(bia, caio)
    for call in (react, unreact):
        r = await call(client, bia, m["id"])
        assert r.status_code == 404 and r.json() == MESSAGE_NOT_FOUND
    assert await stored(m["id"]) == []


@pytest.mark.parametrize("field", ["deleted_at", "hidden_at"])
async def test_deleted_or_hidden_message_is_404(client, field):
    _, chid, _, _, bia, caio = await room(client)
    m = await sent(client, caio, chid, "oi")
    await change_message(m["id"], **{field: WHEN})
    for call in (react, unreact):
        r = await call(client, bia, m["id"])
        assert r.status_code == 404 and r.json() == MESSAGE_NOT_FOUND
    assert (await react(client, bia, uuid4())).json() == MESSAGE_NOT_FOUND  # ou nao existe


async def test_hiding_a_message_closes_it_to_reactions_from_others(client):
    _, chid, ana, _, bia, caio = await room(client)
    m = await sent(client, caio, chid, "oi")
    await react(client, bia, m["id"], "like")
    await change_message(m["id"], hidden_at=WHEN)
    assert await listed(client, ana, chid) == []  # oculta: so o autor ainda le
    assert (await react(client, ana, m["id"])).json() == MESSAGE_NOT_FOUND


# --- quem escreve: so membro ativo ------------------------------------------------------------


async def test_preview_reader_cannot_react_but_can_clear(client, changed):
    """Quem so espia uma comunidade publica le a mensagem (nao e 404), mas nao reage (403)."""
    ana, bia, visitor = await users(client, "ana", "bia", "visitor")
    c = await created(client, ana)  # publica
    await set_member(c["id"], bia)
    chid = (await client.get(f"/communities/{c['id']}/channels", headers=auth(ana))).json()[0]["id"]
    m = await sent(client, ana, chid, "oi")
    await react(client, bia, m["id"], "like")
    changed.clear()

    assert (await listed(client, visitor, chid))[0]["id"] == m["id"]  # le
    r = await react(client, visitor, m["id"], "like")
    assert r.status_code == 403, r.text
    assert await stored(m["id"]) == [(bia["id"], "like")]  # nada gravado
    # desfazer so mexe nas proprias reacoes: sem nenhuma, nada muda e a contagem segue agregada
    r = await unreact(client, visitor, m["id"], "like")
    assert r.status_code == 200 and r.json() == {"reactions": {"like": 1}, "my_reactions": []}
    assert changed == []


async def test_pending_requester_of_public_community_gets_403(client):
    ana, bia = await users(client, "ana", "bia")
    c = await created(client, ana, join_policy="approval")
    chid = (await client.get(f"/communities/{c['id']}/channels", headers=auth(ana))).json()[0]["id"]
    m = await sent(client, ana, chid, "oi")
    await set_member(c["id"], bia, status="pending", role="member")
    assert (await react(client, bia, m["id"])).status_code == 403
    assert await stored(m["id"]) == []


async def test_restricted_minor_reacts_in_private_community(client):
    ana = await make_user(client, "ana")
    kid = await make_user(client, "kid", birth_date=MINOR)
    c = await created(client, ana, visibility="private")
    await set_member(c["id"], kid)
    chid = (await client.get(f"/communities/{c['id']}/channels", headers=auth(ana))).json()[0]["id"]
    m = await sent(client, ana, chid, "oi")
    r = await react(client, kid, m["id"], "party")
    assert r.status_code == 200 and r.json() == {
        "reactions": {"party": 1},
        "my_reactions": ["party"],
    }
    assert (await unreact(client, kid, m["id"], "party")).status_code == 200


async def test_member_of_private_channel_reacts_and_non_member_of_it_does_not(client):
    ana, bia, caio = await users(client, "ana", "bia", "caio")
    c = await created(client, ana, visibility="private")
    await set_member(c["id"], bia)
    await set_member(c["id"], caio)
    chid = await new_channel(client, ana, c["id"], inside=[bia])
    m = await sent(client, ana, chid, "segredo")
    assert (await react(client, bia, m["id"])).status_code == 200
    r = await react(client, caio, m["id"])  # membro da comunidade, fora do canal privado
    assert r.status_code == 404 and r.json() == MESSAGE_NOT_FOUND


# --- corridas e limite ------------------------------------------------------------------------


async def test_identical_simultaneous_reactions_make_one_row(client, slow_commit):  # noqa: F811
    _, chid, ana, _, bia, _ = await room(client)
    m = await sent(client, ana, chid, "oi")
    results = await asyncio.gather(*[react(client, bia, m["id"], "like") for _ in range(4)])
    assert [r.status_code for r in results] == [200] * 4, [r.text for r in results]
    assert all(r.json() == {"reactions": {"like": 1}, "my_reactions": ["like"]} for r in results)
    assert await stored(m["id"]) == [(bia["id"], "like")]


async def test_reacting_while_being_banned(client):
    """Depois de o banimento valer, a reacao nao entra: a permissao e relida apos a trava."""
    cid, chid, ana, _, bia, _ = await room(client, visibility="private")
    m = await sent(client, ana, chid, "oi")
    async with SessionLocal() as s:
        actor = await s.get(User, UUID(ana["id"]))
        await members.ban(s, actor, UUID(cid), UUID(bia["id"]))
        task = asyncio.create_task(react(client, bia, m["id"], "like"))
        await wait_until_blocked()
        await s.commit()
    r = await task
    assert r.status_code == 404 and r.json() == MESSAGE_NOT_FOUND
    assert await stored(m["id"]) == []


async def test_reacting_while_being_removed_from_public_community(client):
    cid, chid, ana, _, bia, _ = await room(client)
    m = await sent(client, ana, chid, "oi")
    async with SessionLocal() as s:
        actor = await s.get(User, UUID(ana["id"]))
        await members.remove_member(s, actor, UUID(cid), UUID(bia["id"]))
        task = asyncio.create_task(react(client, bia, m["id"], "like"))
        await wait_until_blocked()
        await s.commit()
    assert (await task).status_code == 403  # agora so espia
    assert await stored(m["id"]) == []


async def test_rate_limit_is_sixty_per_minute_for_both_routes(client):
    _, chid, ana, _, bia, _ = await room(client)
    m = await sent(client, ana, chid, "oi")
    codes = [(await react(client, bia, m["id"])).status_code for _ in range(30)]
    codes += [(await unreact(client, bia, m["id"])).status_code for _ in range(30)]
    assert codes == [200] * 60
    r = await react(client, bia, m["id"])
    assert r.status_code == 429 and "Retry-After" in r.headers
    assert (await unreact(client, bia, m["id"])).status_code == 429


async def test_banned_status_row_keeps_no_reaction_power(client):
    cid, chid, ana, _, bia, _ = await room(client)
    m = await sent(client, ana, chid, "oi")
    assert (await react(client, bia, m["id"])).status_code == 200
    assert (await ban(client, ana, cid, bia)).status_code == 200
    assert (await react(client, bia, m["id"], "heart")).status_code == 404
    async with SessionLocal() as s:
        row = await s.get(CommunityMember, (UUID(cid), UUID(bia["id"])))
        assert row.status == "banned"
        n = await s.scalar(select(func.count()).select_from(MessageReaction))
    assert n == 1  # a anterior nao e apagada pelo banimento; a nova nao entrou
