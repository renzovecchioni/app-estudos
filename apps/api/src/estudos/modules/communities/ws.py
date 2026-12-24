"""`WebSocket /ws`: avisa que um canal mudou. So ids; o app rele a lista pelo REST (Fase 5).

Do cliente: `auth` (primeiro quadro, em ate 10 s), `subscribe` e `unsubscribe`. Do servidor:
`subscribed`, `error` (`not_found`, `too_many`, `bad_request`), `event` e `revoked`. As respostas
saem na ordem dos pedidos; `auth` e `unsubscribe` validos nao tem resposta.

Leia a lista DEPOIS de `subscribed`: o que foi confirmado antes dele nao gera evento.

Fechamento: 4400 quadro invalido; 4401 sem autenticacao, token invalido ou vencido; 4429 conexoes
demais do mesmo usuario; 1001 servidor encerrando (o uvicorn costuma fechar antes, com 1012);
1011 erro interno; 1013 cliente lento.
O token so vem no quadro `auth`, nunca na URL (que acaba em logs).
"""

import asyncio
import contextlib
import json
import logging
import time
from uuid import UUID

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
from starlette.websockets import WebSocketState

from estudos.core.db import SessionLocal
from estudos.core.realtime import CLOSE_INTERNAL, CLOSE_TRY_AGAIN, Connection, hub
from estudos.core.security import decode_access_claims
from estudos.modules.communities.visibility import channel_readers, get_readable_channel
from estudos.modules.users.models import User

logger = logging.getLogger(__name__)
router = APIRouter()

AUTH_TIMEOUT = 10
SEND_TIMEOUT = 10
CLOSE_TIMEOUT = 3
MAX_FRAME_BYTES = 4096
MAX_SUBSCRIPTIONS = 20

CLOSE_BAD_FRAME = 4400
CLOSE_UNAUTHENTICATED = 4401
CLOSE_TOO_MANY_CONNECTIONS = 4429


class _Close(Exception):
    def __init__(self, code: int) -> None:
        self.code = code


async def _readers(channel_id: UUID, user_ids: set[UUID]) -> set[UUID]:
    async with SessionLocal() as session:
        return await channel_readers(session, channel_id, user_ids)


hub.readers = _readers


def _error(code: str) -> dict:
    return {"type": "error", "code": code}


async def _read_frame(ws: WebSocket) -> dict:
    message = await ws.receive()
    if message["type"] == "websocket.disconnect":
        raise WebSocketDisconnect(message.get("code", 1005))
    text = message.get("text")
    if text is None or len(text) > MAX_FRAME_BYTES:
        raise _Close(CLOSE_BAD_FRAME)
    if len(text.encode("utf-8", "surrogatepass")) > MAX_FRAME_BYTES:
        raise _Close(CLOSE_BAD_FRAME)
    try:
        frame = json.loads(text)
    except (ValueError, RecursionError):
        raise _Close(CLOSE_BAD_FRAME) from None
    if not isinstance(frame, dict):
        raise _Close(CLOSE_BAD_FRAME)
    return frame


async def _authenticate(conn: Connection, frame: dict) -> None:
    if frame.get("type") != "auth":
        raise _Close(CLOSE_BAD_FRAME)
    token = frame.get("token")
    claims = decode_access_claims(token) if isinstance(token, str) else None
    if claims is None:
        raise _Close(CLOSE_UNAUTHENTICATED)
    user_id, expires_at = claims
    async with SessionLocal() as session:
        if await session.get(User, user_id) is None:
            raise _Close(CLOSE_UNAUTHENTICATED)
    if not hub.admit(conn, user_id):
        raise _Close(CLOSE_TOO_MANY_CONNECTIONS)
    conn.close_in(expires_at - time.time(), CLOSE_UNAUTHENTICATED)


async def _subscribe(conn: Connection, channel_id: UUID) -> dict:
    # Antes de olhar o canal: o limite nao revela se ele existe.
    if channel_id not in conn.channels and len(conn.channels) >= MAX_SUBSCRIPTIONS:
        return _error("too_many")
    async with SessionLocal() as session:
        user = await session.get(User, conn.user_id)
        if user is None:
            raise _Close(CLOSE_UNAUTHENTICATED)
        try:
            await get_readable_channel(session, user, channel_id)
        except HTTPException:
            return _error("not_found")  # inexistente e proibido: o mesmo quadro
    hub.subscribe(conn, channel_id)
    return {"type": "subscribed", "channel_id": str(channel_id)}


async def _handle(conn: Connection, frame: dict) -> dict | None:
    kind = frame.get("type")
    if kind not in ("subscribe", "unsubscribe"):
        raise _Close(CLOSE_BAD_FRAME)
    try:
        channel_id = UUID(frame.get("channel_id"))
    except (ValueError, TypeError, AttributeError):
        return _error("bad_request")
    if kind == "subscribe":
        return await _subscribe(conn, channel_id)
    hub.unsubscribe(conn, channel_id)
    return None


async def _receive(ws: WebSocket, conn: Connection) -> None:
    await _authenticate(conn, await _read_frame(ws))
    while True:
        answer = await _handle(conn, await _read_frame(ws))
        if answer is not None:
            conn.push(answer)


async def _send(ws: WebSocket, conn: Connection) -> None:
    while True:
        frame = await conn.next_frame()
        try:
            async with asyncio.timeout(SEND_TIMEOUT):
                await ws.send_json(frame)
        except TimeoutError:
            raise _Close(CLOSE_TRY_AGAIN) from None


async def _until_closed(conn: Connection, work) -> None:
    """Roda `work` e traduz o fim dele no codigo de fechamento da conexao."""
    try:
        await work
    except _Close as exc:
        conn.close(exc.code)
    except WebSocketDisconnect as exc:
        conn.close(exc.code)
    except Exception:
        logger.exception("Tempo real: falha em uma conexao")
        conn.close(CLOSE_INTERNAL)


@router.websocket("/ws")
async def websocket(ws: WebSocket) -> None:
    await ws.accept()
    conn = Connection()
    hub.register(conn)
    conn.close_in(AUTH_TIMEOUT, CLOSE_UNAUTHENTICATED)
    tasks = [
        asyncio.create_task(_until_closed(conn, _receive(ws, conn))),
        asyncio.create_task(_until_closed(conn, _send(ws, conn))),
    ]
    try:
        code = await conn.closed
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        if ws.client_state is WebSocketState.CONNECTED:
            # O cliente pode ter sumido ou nao estar lendo: o fechamento nao espera por ele.
            with contextlib.suppress(Exception):
                async with asyncio.timeout(CLOSE_TIMEOUT):
                    await ws.close(code)
    finally:
        conn.cancel_timer()
        for task in tasks:
            task.cancel()
        hub.unregister(conn)
