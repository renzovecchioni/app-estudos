"""Avisos de tempo real das comunidades, emitidos NA SESSAO da escrita.

Cada um e um `pg_notify` na mesma transacao: so dispara depois do commit, nunca num rollback, e
avisos iguais da mesma transacao viram um. O corpo leva so ids (quem entrega e `core/realtime`).
"""

import json
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.realtime import NOTIFY_CHANNEL
from estudos.modules.communities.models import Channel


async def _notify(session: AsyncSession, **payload: str) -> None:
    body = json.dumps(payload, separators=(",", ":"))
    await session.execute(select(func.pg_notify(NOTIFY_CHANNEL, body)))


async def _live_channels(session: AsyncSession, community_id: UUID) -> list[UUID]:
    found = await session.scalars(
        select(Channel.id)
        .where(Channel.community_id == community_id, Channel.deleted_at.is_(None))
        .order_by(Channel.id)
    )
    return list(found)


async def message(session: AsyncSession, channel_id: UUID) -> None:
    """Mensagem nova ou apagada no canal."""
    await _notify(session, k="event", ch=str(channel_id))


async def changed(session: AsyncSession, channel_id: UUID) -> None:
    """Algo mudou no canal: reacao, mensagem oculta ou reexibida pela moderacao, canal apagado ou
    fechado. A entrega confere a leitura de novo, entao quem a perdeu recebe `revoked`."""
    await _notify(session, k="event", ch=str(channel_id))


async def community_deleted(session: AsyncSession, community_id: UUID) -> None:
    """A comunidade foi apagada: um `changed` por canal vivo, e a entrega encerra as assinaturas."""
    for channel_id in await _live_channels(session, community_id):
        await changed(session, channel_id)


async def revoke(session: AsyncSession, user_id: UUID, channel_id: UUID) -> None:
    """O usuario perdeu o acesso ao canal."""
    await _notify(session, k="revoke", ch=str(channel_id), u=str(user_id))


async def revoke_community(session: AsyncSession, user_id: UUID, community_id: UUID) -> None:
    """O usuario perdeu o acesso a todos os canais da comunidade: um `revoke` por canal vivo."""
    for channel_id in await _live_channels(session, community_id):
        await revoke(session, user_id, channel_id)
