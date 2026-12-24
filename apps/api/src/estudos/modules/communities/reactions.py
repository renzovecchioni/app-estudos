"""Reacoes nas mensagens dos canais: reagir e desfazer (Fase 5).

Uma pessoa pode ter varios codigos na mesma mensagem (a chave e mensagem + pessoa + codigo). As
duas rotas sao idempotentes e devolvem so a contagem por codigo e os codigos de quem pediu: quem
reagiu nunca sai daqui.

Quem pode: reagir e escrever, entao so o membro ATIVO que le a mensagem (`can_write_here`); quem
so espia uma comunidade publica le a mensagem, mas recebe 403. Desfazer so mexe nas reacoes da
propria pessoa e basta ler a mensagem. Mensagem que nao se le e sempre o mesmo 404 de
`get_readable_message`.
"""

from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import delete
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.modules.communities import events, policy
from estudos.modules.communities.messages import lock_own_membership, reactions_of
from estudos.modules.communities.models import Message, MessageReaction
from estudos.modules.communities.schemas import ReactionsOut
from estudos.modules.communities.visibility import (
    can_write_here,
    get_readable_channel,
    get_readable_message,
)
from estudos.modules.profiles.service import require_participation
from estudos.modules.users.models import User


def _check_code(code: str) -> None:
    """422 antes de tocar no banco: a rota ja valida, isto protege quem chama o servico."""
    if code not in policy.REACTION_CODES:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Reacao invalida")


async def _get_reactable_message(session: AsyncSession, viewer: User, message_id: UUID) -> Message:
    """A mensagem em que `viewer` pode reagir: 404 se nao a le, 403 se le sem ser membro ativo.

    A propria linha de `community_members` e travada (compartilhada) e tudo e relido depois dela:
    quem foi removido ou banido enquanto esperava nao reage mais.
    """
    message = await get_readable_message(session, viewer, message_id)
    _, community, _ = await get_readable_channel(session, viewer, message.channel_id)
    await lock_own_membership(session, community.id, viewer.id)
    message = await get_readable_message(session, viewer, message_id)
    _, community, membership = await get_readable_channel(session, viewer, message.channel_id)
    if not can_write_here(viewer, community, membership):
        if membership is not None and membership.status == "active":
            require_participation(viewer, "reagir")
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Entre na comunidade para reagir")
    return message


async def react(session: AsyncSession, viewer: User, message_id: UUID, code: str) -> ReactionsOut:
    """Grava a reacao (repetir nao muda nada) e devolve o resumo. Avisa o canal so se gravou."""
    _check_code(code)
    message = await _get_reactable_message(session, viewer, message_id)
    result = await session.execute(
        pg_insert(MessageReaction)
        .values(message_id=message.id, user_id=viewer.id, code=code)
        .on_conflict_do_nothing(index_elements=["message_id", "user_id", "code"])
    )
    if result.rowcount:
        await events.changed(session, message.channel_id)
    return await reactions_of(session, viewer, message.id)


async def unreact(session: AsyncSession, viewer: User, message_id: UUID, code: str) -> ReactionsOut:
    """Remove a reacao de `viewer` (nao ter reagido tambem e 200) e devolve o resumo."""
    _check_code(code)
    message = await get_readable_message(session, viewer, message_id)
    result = await session.execute(
        delete(MessageReaction).where(
            MessageReaction.message_id == message.id,
            MessageReaction.user_id == viewer.id,
            MessageReaction.code == code,
        )
    )
    if result.rowcount:
        await events.changed(session, message.channel_id)
    return await reactions_of(session, viewer, message.id)
