"""Tempo real: protocolo do `/ws`, quem recebe o que, perda de acesso e o `LISTEN/NOTIFY`.

Os testes de protocolo e de reconferencia chamam `hub.dispatch` direto (sem ouvinte). Os que
partem do REST usam a fixture `live`: o `LISTEN` REAL no banco de teste, para que o caminho
inteiro (escrita, commit, NOTIFY, hub, quadro) seja o de producao. `settled` e `drain` sao
barreiras: depois delas, tudo o que ja foi emitido chegou, sem depender de espera por tempo.
"""

import asyncio
import json
import time
from uuid import UUID, uuid4

import asyncpg
import jwt
import pytest
from sqlalchemy import update

from estudos.core import realtime
from estudos.core.config import get_settings
from estudos.core.db import SessionLocal
from estudos.core.realtime import NOTIFY_CHANNEL, Connection, Hub, dsn_from, hub
from estudos.core.security import create_access_token, create_file_token
from estudos.main import create_app
from estudos.modules.communities import events, ws
from estudos.modules.communities.models import Channel, ChannelMember, Community, CommunityMember
from estudos.modules.users.models import User
from tests.conftest import auth
from tests.queries import count_queries
from tests.test_channels import (
    SCENARIOS,
    delete,
    drop,
    geral,
    new_channel,
    patch,
    seed_channels,
    unreadable_channel,
)
from tests.test_communities import WHEN, created, set_member
from tests.test_community_members import ban, become_minor, leave, remove, set_role, users
from tests.test_follows import MINOR, make_user
from tests.test_messages import erase, room, sent
from tests.test_reactions import react, unreact
from tests.ws_client import Closed, WsClient

NOT_FOUND = '{"type":"error","code":"not_found"}'
DSN = dsn_from(get_settings().database_url)


def event(chid) -> dict:
    return {"type": "event", "channel_id": str(chid)}


def revoked(chid) -> dict:
    return {"type": "revoked", "channel_id": str(chid)}


async def subscribe(c: WsClient, chid) -> dict:
    await c.send_json({"type": "subscribe", "channel_id": str(chid)})
    return await c.receive_json()


async def drain(c: WsClient) -> list[dict]:
    """Todos os quadros ja entregues. A resposta a um pedido invalido, que sai depois deles na
    mesma fila, marca o fim."""
    await c.send_json({"type": "subscribe", "channel_id": "fim"})
    frames = []
    while (frame := await c.receive_json()) != {"type": "error", "code": "bad_request"}:
        frames.append(frame)
    return frames


async def notify(ch, k="event", u=None) -> None:
    """O que o ouvinte entrega ao hub, sem passar pelo Postgres."""
    await hub.dispatch({"k": k, "ch": str(ch)} | ({"u": str(u)} if u else {}))


@pytest.fixture
async def connect():
    """`connect(quem, *canais)`: conexao autenticada e ja assinada. Todas fecham no fim."""
    app, opened = create_app(), []

    async def _connect(who=None, *channels) -> WsClient:
        c = WsClient(app)
        opened.append(c)
        await c.connect()
        if who is not None:
            await c.send_json({"type": "auth", "token": who["access_token"]})
        for chid in channels:
            assert await subscribe(c, chid) == {"type": "subscribed", "channel_id": str(chid)}
        return c

    yield _connect
    for c in opened:
        await c.close()
    assert not hub.connections  # nenhuma conexao esquecida no hub


@pytest.fixture
async def live(connect):
    """O hub com o `LISTEN` real no banco de teste."""
    await hub.start(DSN)
    try:
        async with asyncio.timeout(5):
            await hub.listening.wait()
        yield hub
    finally:
        await hub.stop()


async def settled() -> None:
    """Espera o hub tratar todo NOTIFY ja confirmado: a ordem de entrega e a dos commits."""
    fake, user_id, marker = Connection(), uuid4(), uuid4()
    hub.register(fake)
    assert hub.admit(fake, user_id)
    hub.subscribe(fake, marker)
    async with SessionLocal() as s:
        await events.revoke(s, user_id, marker)
        await s.commit()
    async with asyncio.timeout(5):
        assert await fake.next_frame() == revoked(marker)
    hub.unregister(fake)


def token(user_id, seconds: float, **claims) -> str:
    s = get_settings()
    now = time.time()
    body = {"sub": str(user_id), "iat": now - 100, "exp": now + seconds, "typ": "access"}
    return jwt.encode(body | claims, s.jwt_secret, algorithm=s.jwt_algorithm)


# --- autenticacao -----------------------------------------------------------------------------


async def test_no_auth_in_time_closes_4401(connect, monkeypatch):
    monkeypatch.setattr(ws, "AUTH_TIMEOUT", 0.05)
    c = await connect()
    assert await c.wait_closed() == 4401


def test_auth_deadline_is_ten_seconds():
    assert ws.AUTH_TIMEOUT == 10


async def test_authenticated_connection_outlives_the_auth_deadline(client, connect, monkeypatch):
    monkeypatch.setattr(ws, "AUTH_TIMEOUT", 0.2)
    _, chid, ana, *_ = await room(client)
    c = await connect(ana, chid)
    await asyncio.sleep(0.3)
    assert await drain(c) == []


@pytest.mark.parametrize(
    "bad", ["lixo", "", None, 7, "\ud800", "expired", "file", "refresh", "ghost", "other_secret"]
)
async def test_bad_token_closes_4401(client, connect, bad):
    ana = await make_user(client, "ana")
    value = {
        "expired": token(ana["id"], -5),
        "file": create_file_token(UUID(ana["id"])),
        "refresh": ana["refresh_token"],
        "ghost": create_access_token(uuid4()),  # assinatura valida, usuario que nao existe
        "other_secret": jwt.encode(
            {"sub": ana["id"], "exp": time.time() + 60, "typ": "access"}, "x" * 40
        ),
    }.get(bad, bad)
    c = await connect()
    await c.send_json({"type": "auth", "token": value})
    assert await c.wait_closed() == 4401


async def test_missing_token_closes_4401(connect):
    c = await connect()
    await c.send_json({"type": "auth"})
    assert await c.wait_closed() == 4401


async def test_token_in_the_url_is_ignored(client):
    _, chid, ana, *_ = await room(client)
    c = await WsClient(create_app(), query=f"token={ana['access_token']}").connect()
    await c.send_json({"type": "subscribe", "channel_id": chid})
    assert await c.wait_closed() == 4400  # assinar antes de `auth`
    await c.close()


async def test_connection_closes_when_the_token_expires(client, connect):
    _, chid, ana, *_ = await room(client)
    c = await connect({"access_token": token(ana["id"], 1.6)}, chid)
    await notify(chid)
    assert await c.receive_json() == event(chid)
    assert await c.wait_closed() == 4401
    # renovar, reconectar e assinar de novo funciona
    again = await connect(ana, chid)
    await notify(chid)
    assert await drain(again) == [event(chid)]


async def test_sixth_connection_is_refused_and_closing_frees_a_slot(client, connect):
    _, chid, ana, _, bia, _ = await room(client)
    first, *_ = [await connect(ana, chid) for _ in range(5)]
    sixth = await connect(ana)
    assert await sixth.wait_closed() == 4429
    await connect(bia, chid)  # o teto e por usuario
    await first.close()
    await connect(ana, chid)


# --- quadros malformados ----------------------------------------------------------------------


@pytest.mark.parametrize("authenticated", [False, True])
@pytest.mark.parametrize(
    "text",
    [
        "{",
        "",
        "[]",
        '"auth"',
        "null",
        "{}",
        '{"type":"send"}',
        '{"type":["auth"]}',
        "[" * 4000,
        json.dumps({"type": "subscribe", "channel_id": "x" * 5000}),
        json.dumps({"type": "x", "pad": "é" * 2100}, ensure_ascii=False),  # > 4 KB so em bytes
    ],
    ids=lambda t: t[:12],
)
async def test_malformed_frame_closes_4400(client, connect, text, authenticated):
    c = await connect(await make_user(client, "ana") if authenticated else None)
    await c.send_text(text)
    assert await c.wait_closed() == 4400


@pytest.mark.parametrize("kind", ["subscribe", "unsubscribe"])
async def test_anything_before_auth_closes_4400(connect, kind):
    c = await connect()
    await c.send_json({"type": kind, "channel_id": str(uuid4())})
    assert await c.wait_closed() == 4400


async def test_second_auth_and_binary_frame_close_4400(client, connect):
    ana = await make_user(client, "ana")
    c = await connect(ana)
    await c.send_json({"type": "auth", "token": ana["access_token"]})
    assert await c.wait_closed() == 4400
    c = await connect(ana)
    await c.send_bytes(b'{"type":"unsubscribe"}')
    assert await c.wait_closed() == 4400


async def test_frame_of_exactly_4096_bytes_is_accepted(client, connect):
    _, chid, ana, *_ = await room(client)
    c = await connect(ana)
    frame = json.dumps({"type": "subscribe", "channel_id": chid})
    await c.send_text(frame + " " * (4096 - len(frame)))
    assert (await c.receive_json())["type"] == "subscribed"
    await c.send_text(frame + " " * (4097 - len(frame)))
    assert await c.wait_closed() == 4400


@pytest.mark.parametrize("wrong", ["x", "", None, 3, [], {}])
async def test_invalid_channel_id_is_an_error_not_a_close(client, connect, wrong):
    _, chid, ana, *_ = await room(client)
    c = await connect(ana)
    for kind in ("subscribe", "unsubscribe"):
        await c.send_json({"type": kind, "channel_id": wrong})
        assert await c.receive_json() == {"type": "error", "code": "bad_request"}
    assert (await subscribe(c, chid))["type"] == "subscribed"


# --- assinar ----------------------------------------------------------------------------------


@pytest.mark.parametrize("scenario", SCENARIOS)
async def test_unreadable_channel_is_identical_to_nonexistent(client, connect, scenario):
    viewer, chid, member = await unreadable_channel(client, scenario)
    c = await connect(viewer)
    for channel_id in (chid, uuid4()):
        await c.send_json({"type": "subscribe", "channel_id": str(channel_id)})
        assert await c.receive_text() == NOT_FOUND
    await notify(chid)
    assert await drain(c) == []
    if not scenario.endswith("_deleted"):  # controle: o canal existe e um membro o assina
        await connect(member, chid)


async def test_minor_subscribes_in_a_private_community(client, connect):
    ana = await make_user(client, "ana")
    leo = await make_user(client, None, birth_date=MINOR)
    c = await created(client, ana, visibility="private")
    await set_member(c["id"], leo)
    chid = await geral(client, ana, c["id"])
    sock = await connect(leo, chid)
    await notify(chid)
    assert await drain(sock) == [event(chid)]


async def test_twenty_first_subscription_is_refused(client, connect):
    cid, chid, ana, *_ = await room(client)
    await seed_channels(cid, 21)
    r = await client.get(f"/communities/{cid}/channels", headers=auth(ana))
    first, *rest, extra = [x["id"] for x in r.json()][:21]
    c = await connect(ana, first, *rest)
    for channel_id in (extra, uuid4()):  # o limite nao revela se o canal existe
        assert await subscribe(c, channel_id) == {"type": "error", "code": "too_many"}
    assert (await subscribe(c, first))["type"] == "subscribed"  # repetir nao gasta outra vaga
    await notify(extra)
    assert await drain(c) == []
    await c.send_json({"type": "unsubscribe", "channel_id": first})
    assert (await subscribe(c, extra))["type"] == "subscribed"
    assert await subscribe(c, first) == {"type": "error", "code": "too_many"}


async def test_unsubscribe_stops_events_and_is_idempotent(client, connect):
    _, chid, ana, *_ = await room(client)
    c = await connect(ana, chid)
    for _ in range(2):
        await c.send_json({"type": "unsubscribe", "channel_id": chid})
    assert await drain(c) == []
    await notify(chid)
    assert await drain(c) == []
    assert not hub.subscribers(UUID(chid))


# --- despacho: reconferencia do acesso a cada entrega -----------------------------------------


async def _update(model, *where, **values) -> None:
    async with SessionLocal() as s:
        await s.execute(update(model).where(*where).values(**values))
        await s.commit()


# Mudancas gravadas direto no banco, SEM aviso nenhum: so a reconferencia pode perceber.
LOSSES = {
    "channel_private": lambda chid, cid, uid: _update(
        Channel, Channel.id == chid, visibility="private"
    ),
    "channel_deleted": lambda chid, cid, uid: _update(Channel, Channel.id == chid, deleted_at=WHEN),
    "community_deleted": lambda chid, cid, uid: _update(
        Community, Community.id == cid, deleted_at=WHEN
    ),
    "became_minor": lambda chid, cid, uid: _update(
        User, User.id == uid, birth_date=WHEN.date().replace(year=2015)
    ),
    "lost_birth_date": lambda chid, cid, uid: _update(User, User.id == uid, birth_date=None),
    "lost_username": lambda chid, cid, uid: _update(User, User.id == uid, username=None),
}


@pytest.mark.parametrize("loss", LOSSES)
async def test_preview_reader_is_rechecked_on_delivery(client, connect, loss):
    cid, chid, ana, *_ = await room(client)
    duda = await make_user(client, "duda")  # nao e membro: le pela previa
    preview, admin = await connect(duda, chid), await connect(ana, chid)
    await notify(chid)
    assert await drain(preview) == await drain(admin) == [event(chid)]
    await LOSSES[loss](UUID(chid), UUID(cid), UUID(duda["id"]))
    for first in (True, False):
        await notify(chid)
        lost, kept = await drain(preview), await drain(admin)
        assert lost == ([revoked(chid)] if first else [])  # uma vez so, e nenhum evento depois
        if loss.endswith("_deleted"):
            assert kept == lost
        else:
            assert kept == [event(chid)]


@pytest.mark.parametrize("state", ["removed", "banned", "pending"])
async def test_member_of_private_community_is_rechecked_on_delivery(client, connect, state):
    cid, chid, _, _, bia, _ = await room(client, visibility="private")
    c = await connect(bia, chid)
    mine = (
        CommunityMember.community_id == UUID(cid),
        CommunityMember.user_id == UUID(bia["id"]),
    )
    if state == "removed":
        async with SessionLocal() as s:
            await s.delete(await s.get(CommunityMember, (UUID(cid), UUID(bia["id"]))))
            await s.commit()
    else:
        await _update(CommunityMember, *mine, status=state)
    await notify(chid)
    assert await drain(c) == [revoked(chid)]


async def test_leaving_the_private_channel_list_is_rechecked_on_delivery(client, connect):
    cid, _, ana, _, bia, _ = await room(client)
    chid = await new_channel(client, ana, cid, inside=[bia])
    c, admin = await connect(bia, chid), await connect(ana, chid)
    async with SessionLocal() as s:
        await s.delete(await s.get(ChannelMember, (UUID(chid), UUID(bia["id"]))))
        await s.commit()
    await notify(chid)
    assert await drain(c) == [revoked(chid)]
    assert await drain(admin) == [event(chid)]
    await _update(CommunityMember, CommunityMember.user_id == UUID(ana["id"]), role="moderator")
    async with SessionLocal() as s:
        await s.delete(await s.get(ChannelMember, (UUID(chid), UUID(ana["id"]))))
        await s.commit()
    await notify(chid)
    assert await drain(admin) == [revoked(chid)]


async def test_recheck_is_one_query_per_event_whatever_the_audience(client, connect):
    _, chid, ana, mod, bia, caio = await room(client)
    socks = [await connect(who, chid) for who in (ana, mod, bia, caio, caio)]
    n, _ = await count_queries(notify(chid))
    assert n == 1
    for c in socks:
        assert await drain(c) == [event(chid)]
    n, _ = await count_queries(notify(uuid4()))  # sem assinante neste processo: nem consulta
    assert n == 0


async def test_explicit_revoke_reaches_only_that_user_and_channel(client, connect):
    cid, chid, ana, _, bia, _ = await room(client)
    other = await new_channel(client, ana, cid)
    one, two = [await connect(bia, chid, other) for _ in range(2)]
    admin = await connect(ana, chid)
    await notify(chid, k="revoke", u=bia["id"])
    await notify(chid)
    await notify(other)
    for c in (one, two):  # todas as conexoes da pessoa
        assert await drain(c) == [revoked(chid), event(other)]
    assert await drain(admin) == [event(chid)]


@pytest.mark.parametrize(
    "payload",
    [{}, {"k": "event"}, {"k": "event", "ch": "x"}, {"k": "outro", "ch": str(uuid4())},
     {"k": "revoke", "ch": str(uuid4())}, {"k": "revoke", "ch": str(uuid4()), "u": 3}, [], None],
)  # fmt: skip
async def test_unknown_payload_is_ignored(payload):
    await hub.dispatch(payload)


async def test_failed_recheck_delivers_nothing_and_closes(client, connect, monkeypatch):
    """Sem conseguir conferir, nada e entregue; a conexao fecha para o app reconectar e reler."""
    cid, chid, ana, *_ = await room(client)
    other = await new_channel(client, ana, cid)
    c, bystander = await connect(ana, chid), await connect(ana, other)

    async def broken(channel_id, user_ids):
        raise RuntimeError("banco fora do ar")

    with monkeypatch.context() as m:
        m.setattr(hub, "readers", broken)
        await notify(chid)
    with pytest.raises(Closed):
        await c.receive_json()
    assert c.close_code == 1011
    await notify(other)
    assert await drain(bystander) == [event(other)]


async def test_hub_without_a_reader_check_delivers_nothing():
    own = Hub()
    conn, chid = Connection(), uuid4()
    own.register(conn)
    assert own.admit(conn, uuid4())
    own.subscribe(conn, chid)
    await own.dispatch({"k": "event", "ch": str(chid)})
    assert await conn.next_frame() == revoked(chid)


# --- cliente lento ----------------------------------------------------------------------------


async def test_slow_client_does_not_block_others_and_events_coalesce(client, connect):
    cid, chid, ana, _, bia, _ = await room(client)
    other = await new_channel(client, ana, cid)
    slow, fast = await connect(bia, chid, other), await connect(ana, chid)
    slow.pause()
    for _ in range(200):
        await notify(chid)
        assert await fast.receive_json(timeout=1) == event(chid)
    await notify(other)
    slow.resume()
    frames = await drain(slow)
    # Um que ja estava saindo e no maximo um pendente por canal.
    assert frames in ([event(chid), event(chid), event(other)], [event(chid), event(other)])


async def test_client_that_never_reads_is_dropped(client, connect, monkeypatch):
    monkeypatch.setattr(ws, "SEND_TIMEOUT", 0.05)
    _, chid, ana, *_ = await room(client)
    c = await connect(ana, chid)
    c.pause()
    await notify(chid)
    assert await c.wait_closed() == 1013


async def test_full_queue_drops_the_connection():
    conn = Connection()
    for _ in range(realtime.MAX_QUEUE):
        conn.push({"type": "error", "code": "not_found"})
    assert not conn.closed.done()
    conn.push({"type": "error", "code": "not_found"})
    assert conn.closed.result() == 1013


# --- do REST ao WebSocket (LISTEN real) -------------------------------------------------------


async def test_message_reaction_and_delete_reach_only_that_channel(client, connect, live):
    cid, chid, ana, _, bia, caio = await room(client)
    other = await new_channel(client, ana, cid)
    here, preview, there = (
        await connect(bia, chid),
        await connect(await make_user(client, "duda"), chid),
        await connect(caio, other),
    )

    async def delivered() -> None:
        await settled()
        for c in (here, preview):
            [frame] = await drain(c)
            assert frame == event(chid) and set(frame) == {"type", "channel_id"}
        assert await drain(there) == []

    m = await sent(client, ana, chid, "segredo da turma")
    await delivered()
    assert (await react(client, caio, m["id"], "like")).status_code == 200
    await delivered()
    assert (await unreact(client, caio, m["id"], "like")).status_code == 200
    await delivered()
    assert (await erase(client, ana, m["id"])).status_code == 204
    await delivered()
    await sent(client, ana, other, "oi")
    await settled()
    assert await drain(there) == [event(other)] and await drain(here) == []


async def test_refused_write_notifies_nobody(client, connect, live):
    _, chid, ana, *_ = await room(client)
    duda = await make_user(client, "duda")
    c = await connect(ana, chid)
    r = await client.post(f"/channels/{chid}/messages", json={"body": "oi"}, headers=auth(duda))
    assert r.status_code == 403
    await settled()
    assert await drain(c) == []


@pytest.mark.parametrize("how", ["remove", "ban", "leave", "minor"])
async def test_leaving_the_community_revokes_and_stops_events(client, connect, live, how):
    # Em publica, quem sai ou e removido ainda le os publicos pela previa: o aviso explicito
    # encerra a assinatura mesmo assim, e o app decide se assina de novo.
    cid, chid, ana, _, bia, caio = await room(client)
    secret = await new_channel(client, ana, cid, inside=[bia])
    c, stays = await connect(bia, chid, secret), await connect(caio, chid)
    if how == "minor":
        await become_minor(client, bia)
    else:
        call = {
            "remove": lambda: remove(client, ana, cid, bia),
            "ban": lambda: ban(client, ana, cid, bia),
            "leave": lambda: leave(client, bia, cid),
        }[how]
        assert (await call()).status_code in (200, 204)
    await settled()
    frames = await drain(c)
    assert sorted(map(str, frames)) == sorted(map(str, [revoked(chid), revoked(secret)]))
    await sent(client, ana, chid, "oi")
    await sent(client, ana, secret, "oi")
    await settled()
    assert await drain(c) == []
    assert await drain(stays) == [event(chid)]
    assert await subscribe(c, secret) == {"type": "error", "code": "not_found"}
    again = (await subscribe(c, chid))["type"]
    assert again == ("subscribed" if how in ("remove", "leave") else "error")


async def test_channel_removal_privatization_and_demotion_revoke(client, connect, live):
    cid, chid, ana, mod, bia, caio = await room(client)
    duda, eva = await users(client, "duda", "eva")
    await set_member(cid, duda, role="admin")
    secret = await new_channel(client, ana, cid, "Secreto", inside=[bia])
    member, admin2 = await connect(bia, secret), await connect(duda, secret)
    owner = await connect(ana, secret)

    assert (await drop(client, ana, secret, bia)).status_code in (200, 204)
    assert (await set_role(client, ana, cid, duda, "member")).status_code == 200
    await sent(client, ana, secret, "oi")
    await settled()
    assert await drain(member) == [revoked(secret)]
    assert await drain(admin2) == [revoked(secret)]
    assert await drain(owner) == [event(secret)]

    notices = await new_channel(client, ana, cid, "Avisos")
    left_out, kept, preview = (
        await connect(caio, notices),
        await connect(mod, notices),
        await connect(eva, notices),  # nao membro: ninguem sabe que ela lia
    )
    r = await patch(client, ana, notices, visibility="private", member_ids=[mod["id"]])
    assert r.status_code == 200
    await settled()
    assert await drain(left_out) == [revoked(notices)]
    assert await drain(preview) == [revoked(notices)]  # na hora, sem esperar outra mensagem
    assert await drain(kept) == [event(notices)]
    await sent(client, ana, notices, "oi")
    await settled()
    assert await drain(left_out) == [] and await drain(preview) == []
    assert await drain(kept) == [event(notices)]


async def test_deleting_channel_or_community_revokes_everyone(client, connect, live):
    cid, chid, ana, _, bia, _ = await room(client)
    duda = await make_user(client, "duda")
    other = await new_channel(client, ana, cid)
    socks = [await connect(who, chid, other) for who in (ana, bia, duda)]
    assert (await delete(client, ana, other)).status_code == 204
    await settled()
    for c in socks:
        assert await drain(c) == [revoked(other)]
    assert (await client.delete(f"/communities/{cid}", headers=auth(ana))).status_code == 204
    await settled()
    for c in socks:
        assert await drain(c) == [revoked(chid)]


async def test_community_without_successor_revokes_preview_readers(client, connect, live):
    ana, duda = await users(client, "ana", "duda")
    cid = (await created(client, ana))["id"]
    chid = await geral(client, ana, cid)
    c = await connect(duda, chid)
    await become_minor(client, ana)
    await settled()
    assert await drain(c) == [revoked(chid)]


async def test_reconnecting_and_resubscribing_works(client, connect, live):
    _, chid, ana, _, bia, _ = await room(client)
    c = await connect(bia, chid)
    await c.close()
    await sent(client, ana, chid, "perdida")
    again = await connect(bia, chid)
    await sent(client, ana, chid, "oi")
    await settled()
    assert event(chid) in await drain(again)


# --- avisos na transacao da escrita -----------------------------------------------------------


@pytest.fixture
async def raw():
    """Ouvinte cru, independente do hub: a lista de payloads recebidos."""
    got: asyncio.Queue[str] = asyncio.Queue()
    conn = await asyncpg.connect(DSN)
    await conn.add_listener(NOTIFY_CHANNEL, lambda _c, _p, _ch, payload: got.put_nowait(payload))
    yield got
    await conn.close()


async def _emit(sql, chid) -> None:
    await sql.execute("SELECT pg_notify($1, $2)", NOTIFY_CHANNEL, str(chid))


async def test_notify_only_after_commit_and_never_after_rollback(raw):
    writer = await asyncpg.connect(DSN)
    try:
        tx = writer.transaction()
        await tx.start()
        await _emit(writer, "a")
        with pytest.raises(TimeoutError):
            await asyncio.wait_for(raw.get(), 0.2)
        await tx.commit()
        assert await asyncio.wait_for(raw.get(), 5) == "a"
        tx = writer.transaction()
        await tx.start()
        await _emit(writer, "desfeita")
        await tx.rollback()
        await _emit(writer, "b")  # se a desfeita fosse chegar, chegaria antes desta
        assert await asyncio.wait_for(raw.get(), 5) == "b"
    finally:
        await writer.close()


async def test_events_are_sent_in_the_session_of_the_write(raw):
    a, b, c, user_id = (uuid4() for _ in range(4))
    async with SessionLocal() as s:
        await events.message(s, a)
        await s.rollback()
        await events.message(s, a)
        await events.changed(s, b)
        await events.revoke(s, user_id, c)
        with pytest.raises(TimeoutError):
            await asyncio.wait_for(raw.get(), 0.2)
        await s.commit()
    payloads = [await asyncio.wait_for(raw.get(), 5) for _ in range(3)]
    assert [json.loads(p) for p in payloads] == [
        {"k": "event", "ch": str(a)},
        {"k": "event", "ch": str(b)},
        {"k": "revoke", "ch": str(c), "u": str(user_id)},
    ]
    assert all(len(p.encode()) < 200 for p in payloads)  # o teto do NOTIFY e 8000 bytes
    assert raw.empty()


async def test_revoke_community_emits_one_per_live_channel(client, raw):
    ana = await make_user(client, "ana")
    cid = (await created(client, ana))["id"]
    await seed_channels(cid, 19)
    await seed_channels(cid, 2, deleted_at=WHEN)
    r = await client.get(f"/communities/{cid}/channels", headers=auth(ana))
    async with SessionLocal() as s:
        await events.revoke_community(s, UUID(ana["id"]), UUID(cid))
        await s.commit()
    got = [json.loads(await asyncio.wait_for(raw.get(), 5)) for _ in range(20)]
    assert {p["ch"] for p in got} == {x["id"] for x in r.json()} and len(r.json()) == 20
    assert {(p["k"], p["u"]) for p in got} == {("revoke", ana["id"])}
    assert raw.empty()


# --- ouvinte: queda e volta -------------------------------------------------------------------


async def test_dropped_listener_reconnects_and_resyncs(client, connect, live):
    cid, chid, ana, _, bia, _ = await room(client)
    other = await new_channel(client, ana, cid)
    c = await connect(bia, chid, other)
    pid = live.listener_pid
    killer = await asyncpg.connect(DSN)
    try:
        # So o backend do proprio ouvinte: pid E nome de aplicacao E banco de teste conferem.
        killed = await killer.fetch(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity"
            " WHERE pid = $1 AND application_name = $2 AND datname = current_database()",
            pid,
            realtime.LISTENER_NAME,
        )
        assert len(killed) == 1
    finally:
        await killer.close()
    # Ao voltar, um `event` por canal assinado: nao ha como saber o que se perdeu.
    frames = [await c.receive_json(), await c.receive_json()]
    assert sorted(map(str, frames)) == sorted(map(str, [event(chid), event(other)]))
    assert live.listening.is_set() and live.listener_pid != pid
    await sent(client, ana, chid, "oi")
    await settled()
    assert await drain(c) == [event(chid)]


async def test_listener_backoff_grows_up_to_the_cap_and_recovers(monkeypatch):
    waits, attempts = [], 0

    async def failing(*args, **kwargs):
        nonlocal attempts
        attempts += 1
        if attempts <= 9:
            raise OSError("recusada")
        return await asyncpg.connect(*args, **kwargs)

    async def no_wait(seconds):
        waits.append(seconds)

    own = Hub(connect=failing, sleep=no_wait)
    await own.start(DSN)
    try:
        async with asyncio.timeout(5):
            await own.listening.wait()
    finally:
        await own.stop()
    assert waits == [0.5, 1, 2, 4, 8, 16, 30, 30, 30]


async def test_burst_is_coalesced_and_a_failure_does_not_kill_the_worker():
    seen = []
    chid, other = uuid4(), uuid4()

    async def readers(channel_id, user_ids):
        seen.append(channel_id)
        await asyncio.sleep(0)
        return user_ids

    own = Hub(readers)
    conn, user_id = Connection(), uuid4()
    own.register(conn)
    own.admit(conn, user_id)
    for channel_id in (chid, other):
        own.subscribe(conn, channel_id)
    await own.start(DSN)
    try:
        for raw_payload in ("{", "null", "[" * 7000):
            own.on_notify(None, 0, NOTIFY_CHANNEL, raw_payload)
        for _ in range(500):
            own.on_notify(None, 0, NOTIFY_CHANNEL, json.dumps({"k": "event", "ch": str(chid)}))
        own.on_notify(None, 0, NOTIFY_CHANNEL, json.dumps({"k": "event", "ch": str(other)}))
        async with asyncio.timeout(5):
            assert [await conn.next_frame(), await conn.next_frame()] == [
                event(chid),
                event(other),
            ]
        assert seen.count(chid) <= 2  # uma pelo lote e talvez a da ressincronizacao inicial
    finally:
        own.unregister(conn)
        await own.stop()


@pytest.mark.parametrize(
    ("url", "dsn"),
    [
        ("postgresql+asyncpg://u:p%40@h:5434/db", "postgresql://u:p%40@h:5434/db"),
        ("postgresql://u@h/db", "postgresql://u@h/db"),
        ("postgresql+asyncpg://u@h/db?ssl=require", "postgresql://u@h/db?sslmode=require"),
    ],
)
def test_dsn_from(url, dsn):
    assert dsn_from(url) == dsn


# --- ciclo de vida ----------------------------------------------------------------------------


async def test_lifespan_starts_and_stops_the_hub_without_leaking(client):
    _, chid, ana, *_ = await room(client)
    before = asyncio.all_tasks()
    app = create_app()
    socks = [WsClient(app), WsClient(app)]
    async with app.router.lifespan_context(app):
        async with asyncio.timeout(5):
            await hub.listening.wait()
        for c in socks:
            await c.connect()
        await socks[0].send_json({"type": "auth", "token": ana["access_token"]})
        assert (await subscribe(socks[0], chid))["type"] == "subscribed"
        await sent(client, ana, chid, "oi")
        assert await socks[0].receive_json() == event(chid)
    for c in socks:  # tambem a que ainda nao tinha se autenticado
        assert await c.wait_closed() == 1001
        await c.close()
    assert not hub.connections and not hub.listening.is_set()
    assert asyncio.all_tasks() == before
    async with app.router.lifespan_context(app):  # sobe de novo no mesmo processo
        async with asyncio.timeout(5):
            await hub.listening.wait()
    assert asyncio.all_tasks() == before


async def test_api_starts_even_if_the_listener_cannot_connect():
    own = Hub()
    await own.start("postgresql://estudos@127.0.0.1:1/estudos_test")
    await asyncio.sleep(0.05)
    assert not own.listening.is_set()
    async with asyncio.timeout(2):
        await own.stop()


async def test_disconnect_frees_everything(client, connect):
    _, chid, ana, *_ = await room(client)
    before = asyncio.all_tasks()
    c = await connect(ana, chid)
    await c.close()
    assert not hub.connections and not hub.subscribers(UUID(chid))
    assert asyncio.all_tasks() == before
