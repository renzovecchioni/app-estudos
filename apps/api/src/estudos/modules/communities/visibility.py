"""Porta UNICA de leitura de comunidades e canais: o SQL de `policy.can_see_community` e de
`policy.can_read_channel`.

Toda rota que le ou age sobre uma comunidade usa `visible_communities` (listas, imagem) ou
`get_visible_community` (uma por id). A paridade com a regra pura e testada no produto
cartesiano completo em `tests/test_community_visibility_parity.py`: mudou uma, muda a outra.
Para canais, o mesmo com `readable_channels`, `get_readable_channel`, `channel_readers` e
`tests/test_channel_visibility_parity.py`; para mensagens, `readable_messages`,
`get_readable_message` e `tests/test_message_parity.py`.
"""

from collections.abc import Collection
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import ColumnElement, Uuid, and_, any_, func, literal, or_, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.modules.communities import policy
from estudos.modules.communities.models import (
    Channel,
    ChannelMember,
    Community,
    CommunityMember,
    Message,
)
from estudos.modules.profiles.models import Block
from estudos.modules.profiles.policy import can_participate
from estudos.modules.profiles.service import adult_filter, participant_filter
from estudos.modules.users.models import User
from estudos.modules.users.policy import is_restricted_minor

# Mesma mensagem para inexistente, apagada, privada alheia, pedido pendente, banido e menor.
COMMUNITY_NOT_FOUND = "Comunidade nao encontrada"
# Mesma mensagem para inexistente, apagado, de comunidade que nao se ve e privado de que nao se le.
CHANNEL_NOT_FOUND = "Canal nao encontrado"
# Mesma mensagem para inexistente, apagada, oculta, de bloqueado, de menor em publica e de canal
# que nao se le.
MESSAGE_NOT_FOUND = "Mensagem nao encontrada"


def membership_is(viewer: User, *statuses: str) -> ColumnElement[bool]:
    """O visitante tem, na `Community` da consulta externa, um vinculo em um destes estados."""
    return (
        select(CommunityMember.user_id)
        .where(
            CommunityMember.community_id == Community.id,
            CommunityMember.user_id == viewer.id,
            CommunityMember.status.in_(statuses),
        )
        .correlate(Community)
        .exists()
    )


def visible_communities(viewer: User) -> ColumnElement[bool]:
    """Condicao sobre `Community` equivalente a `can_see_community` para `viewer`.

    Apagada: ninguem. Privada: so membro ativo. Publica: membro ativo ou quem participa da rede
    e nao foi banido; menor restrito nunca, nem com vinculo antigo.
    """
    active = membership_is(viewer, "active")
    allowed = [and_(Community.visibility == "private", active)]
    if not is_restricted_minor(viewer.birth_date):
        participates = can_participate(viewer.birth_date, viewer.username)
        reachable = ~membership_is(viewer, "banned") if participates else active
        allowed.append(and_(Community.visibility == "public", reachable))
    return and_(Community.deleted_at.is_(None), or_(*allowed))


async def get_membership(
    session: AsyncSession, community_id: UUID, user_id: UUID
) -> CommunityMember | None:
    """O vinculo em QUALQUER estado: confira `status` antes de usar `role`."""
    return await session.scalar(
        select(CommunityMember).where(
            CommunityMember.community_id == community_id, CommunityMember.user_id == user_id
        )
    )


async def get_visible_community(
    session: AsyncSession, viewer: User, community_id: UUID
) -> tuple[Community, CommunityMember | None]:
    """A comunidade e o vinculo do visitante, ou 404 sem dizer por que.

    O vinculo pode ser `None` (previa de publica) ou `pending`: use `active_role` para saber o
    papel que vale. Uma consulta so, para que permissao e vinculo sejam do mesmo instante; ela
    rele o que ja estava na sessao, entao repeti-la depois de uma trava da o estado atual.
    """
    row = (
        await session.execute(
            select(Community, CommunityMember)
            .outerjoin(
                CommunityMember,
                and_(
                    CommunityMember.community_id == Community.id,
                    CommunityMember.user_id == viewer.id,
                ),
            )
            .where(Community.id == community_id, visible_communities(viewer))
            .execution_options(populate_existing=True)
        )
    ).first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, COMMUNITY_NOT_FOUND)
    return row[0], row[1]


def active_role(membership: CommunityMember | None) -> str | None:
    """O papel que vale: so o de vinculo ATIVO (a linha de um banido pode ter `admin`)."""
    if membership is None or membership.status != "active":
        return None
    return membership.role


def active_member_count():
    """Subconsulta escalar: membros ativos da `Community` da consulta externa."""
    return (
        select(func.count())
        .select_from(CommunityMember)
        .where(CommunityMember.community_id == Community.id, CommunityMember.status == "active")
        .correlate(Community)
        .scalar_subquery()
    )


def listed_communities() -> ColumnElement[bool]:
    """Condicao sobre `Community`: publica e nao apagada, o que a Rede pode citar no selo do
    post e na busca (que ainda exige participar da rede). NAO da acesso: abrir a comunidade
    continua em `visible_communities`.
    """
    return and_(Community.visibility == "public", Community.deleted_at.is_(None))


# --- canais -------------------------------------------------------------------------------


def readable_channels(viewer: User) -> ColumnElement[bool]:
    """Condicao sobre `Channel` equivalente a `can_read_channel` para `viewer`.

    Canal vivo de comunidade visivel e: publico, ou privado para o membro ATIVO que esta no canal
    ou e admin. Moderador fora do canal privado nao o le. Nao depende de `Community` na consulta
    externa.
    """
    in_channel = (
        select(ChannelMember.user_id)
        .where(ChannelMember.channel_id == Channel.id, ChannelMember.user_id == viewer.id)
        .correlate(Channel)
        .exists()
    )
    reads_private = (
        select(CommunityMember.user_id)
        .where(
            CommunityMember.community_id == Community.id,
            CommunityMember.user_id == viewer.id,
            CommunityMember.status == "active",
            or_(CommunityMember.role == "admin", in_channel),
        )
        .correlate(Channel, Community)
        .exists()
    )
    return and_(
        Channel.deleted_at.is_(None),
        select(Community.id)
        .where(
            Community.id == Channel.community_id,
            visible_communities(viewer),
            or_(
                Channel.visibility == "public",
                and_(Channel.visibility == "private", reads_private),
            ),
        )
        .correlate(Channel)
        .exists(),
    )


async def get_readable_channel(
    session: AsyncSession, viewer: User, channel_id: UUID
) -> tuple[Channel, Community, CommunityMember | None]:
    """O canal, a comunidade e o vinculo do visitante, ou 404 sem dizer por que.

    Como em `get_visible_community`: uma consulta so, que rele o que ja estava na sessao, e o
    vinculo pode ser `None` ou `pending` (use `active_role`).
    """
    row = (
        await session.execute(
            select(Channel, Community, CommunityMember)
            .join(Community, Community.id == Channel.community_id)
            .outerjoin(
                CommunityMember,
                and_(
                    CommunityMember.community_id == Community.id,
                    CommunityMember.user_id == viewer.id,
                ),
            )
            .where(Channel.id == channel_id, readable_channels(viewer))
            .execution_options(populate_existing=True)
        )
    ).first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, CHANNEL_NOT_FOUND)
    return row[0], row[1], row[2]


async def channel_readers(
    session: AsyncSession, channel_id: UUID, user_ids: Collection[UUID]
) -> set[UUID]:
    """Quais destes usuarios leem o canal agora: `can_read_channel` para varios de uma vez.

    Usada a cada entrega do tempo real, por isso uma consulta so, seja qual for a quantidade. A
    mesma tabela verdade de `readable_channels`, conferida no mesmo teste de paridade.
    """
    active = CommunityMember.status == "active"
    sees = or_(
        and_(Community.visibility == "private", active),
        and_(
            Community.visibility == "public",
            adult_filter(),
            CommunityMember.status.is_distinct_from("banned"),
            or_(active, participant_filter()),
        ),
    )
    reads = or_(
        Channel.visibility == "public",
        and_(
            Channel.visibility == "private",
            active,
            or_(CommunityMember.role == "admin", ChannelMember.user_id.is_not(None)),
        ),
    )
    found = await session.scalars(
        select(User.id)
        .join(Channel, Channel.id == channel_id)
        .join(Community, Community.id == Channel.community_id)
        .outerjoin(
            CommunityMember,
            and_(CommunityMember.community_id == Community.id, CommunityMember.user_id == User.id),
        )
        .outerjoin(
            ChannelMember,
            and_(ChannelMember.channel_id == Channel.id, ChannelMember.user_id == User.id),
        )
        .where(
            # Um parametro so (vetor): `IN` com milhares de ids estouraria o limite do protocolo.
            User.id == any_(literal(list(user_ids), ARRAY(Uuid))),
            Channel.deleted_at.is_(None),
            Community.deleted_at.is_(None),
            sees,
            reads,
        )
    )
    return set(found)


def can_write_here(viewer: User, community: Community, membership: CommunityMember | None) -> bool:
    """`policy.can_write_channel` para um canal que `viewer` JA LE (`get_readable_channel`).

    O canal privado ja foi conferido na leitura, entao aqui ele vale como um publico.
    """
    return policy.can_write_channel(
        visibility=community.visibility,
        status=membership.status if membership else None,
        role=active_role(membership),
        channel_visibility="public",
        in_channel=False,
        viewer_participates=can_participate(viewer.birth_date, viewer.username),
        restricted_minor=is_restricted_minor(viewer.birth_date),
    )


# --- mensagens ----------------------------------------------------------------------------


def blocked_with_author(viewer: User) -> ColumnElement[bool]:
    """Ha bloqueio entre `viewer` e o autor da `Message` da consulta externa, em algum sentido."""
    return (
        select(Block.blocker_id)
        .where(
            or_(
                and_(Block.blocker_id == viewer.id, Block.blocked_id == Message.author_id),
                and_(Block.blocker_id == Message.author_id, Block.blocked_id == viewer.id),
            )
        )
        .correlate(Message)
        .exists()
    )


def author_is_adult() -> ColumnElement[bool]:
    """O autor da `Message` da consulta externa e hoje maior de idade com data conhecida."""
    return (
        select(User.id)
        .where(User.id == Message.author_id, adult_filter())
        .correlate(Message)
        .offset(0)
        .exists()
    )


def readable_messages(viewer: User) -> ColumnElement[bool]:
    """Condicao sobre `Message` equivalente a `can_read_message` para `viewer`.

    Canal legivel (`readable_channels`) e nao apagada e: o autor, ou (nao oculta, sem bloqueio
    com o autor em nenhum sentido e, em comunidade publica, autor maior de idade). Nao depende
    de `Channel`, `Community` nem do autor na consulta externa.
    """
    # `OFFSET 0` nas subconsultas: sem ele o Postgres pode troca-las por um hash de TODOS os
    # canais ou adultos do banco, em vez de uma busca pela chave a cada mensagem.
    in_private_community = (
        select(Channel.id)
        .join(Community, Community.id == Channel.community_id)
        .where(Channel.id == Message.channel_id, Community.visibility == "private")
        .correlate(Message)
        .offset(0)
        .exists()
    )
    return and_(
        Message.deleted_at.is_(None),
        select(Channel.id)
        .where(Channel.id == Message.channel_id, readable_channels(viewer))
        .correlate(Message)
        .offset(0)
        .exists(),
        or_(
            Message.author_id == viewer.id,
            and_(
                Message.hidden_at.is_(None),
                ~blocked_with_author(viewer),
                or_(in_private_community, author_is_adult()),
            ),
        ),
    )


async def get_readable_message(session: AsyncSession, viewer: User, message_id: UUID) -> Message:
    """A mensagem, se `viewer` pode le-la; senao 404 sem dizer por que. Rele o que ja estava na
    sessao, entao repeti-la depois de uma trava da o estado atual."""
    message = await session.scalar(
        select(Message)
        .where(Message.id == message_id, readable_messages(viewer))
        .execution_options(populate_existing=True)
    )
    if message is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, MESSAGE_NOT_FOUND)
    return message
