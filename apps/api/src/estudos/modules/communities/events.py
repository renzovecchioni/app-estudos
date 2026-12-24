"""Avisos de tempo real das comunidades, emitidos NA SESSAO da escrita.

Corpo vazio por enquanto: a Task 9 da Fase 5 liga cada um a um `pg_notify` na mesma transacao
(so dispara depois do commit). Quem chama ja usa a assinatura final.
"""

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession


async def message(session: AsyncSession, channel_id: UUID) -> None:
    """Mensagem nova ou apagada no canal."""


async def changed(session: AsyncSession, channel_id: UUID) -> None:
    """Algo mudou no canal: mensagem oculta ou reexibida pela moderacao, reacao."""


async def revoke(session: AsyncSession, user_id: UUID, channel_id: UUID) -> None:
    """O usuario perdeu o acesso ao canal."""


async def revoke_community(session: AsyncSession, user_id: UUID, community_id: UUID) -> None:
    """O usuario perdeu o acesso a todos os canais da comunidade."""
