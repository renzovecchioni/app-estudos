"""Canais de uma comunidade e membros dos canais privados (Fase 5).

Agir sobre um canal exige LE-LO (senao 404, sem dizer por que) e moderar a comunidade (senao
403). Por isso o moderador que nao esta num canal privado nao o administra; o admin le todos.

Toda escrita segura a linha da comunidade (ordem das travas no topo de `members`) e rele a
permissao depois dela.
"""

from collections.abc import Collection
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import delete, func, insert, or_, select, true
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.text import fold_search
from estudos.modules.communities import events, policy
from estudos.modules.communities.members import (
    MEMBER_NOT_FOUND,
    MODERATION_ONLY,
    require_moderator,
)
from estudos.modules.communities.models import Channel, ChannelMember, Community, CommunityMember
from estudos.modules.communities.schemas import (
    ChannelIn,
    ChannelMemberOut,
    ChannelMembersOut,
    ChannelUpdate,
)
from estudos.modules.communities.service import (
    ADMIN_ONLY,
    get_readable_channels,
    lock_people,
    lock_visible_community,
)
from estudos.modules.communities.visibility import (
    active_role,
    get_readable_channel,
    get_visible_community,
)
from estudos.modules.profiles.service import adult_filter, blocked_ids
from estudos.modules.users import clock
from estudos.modules.users.models import User


def _conflict(detail: str) -> HTTPException:
    return HTTPException(status.HTTP_409_CONFLICT, detail)


async def list_channels(session: AsyncSession, viewer: User, community_id: UUID) -> list[Channel]:
    """So os que `viewer` le; nada indica que existam outros."""
    await get_visible_community(session, viewer, community_id)
    return await get_readable_channels(session, viewer, community_id)


# --- permissao e travas -------------------------------------------------------------------


async def _get_moderated(
    session: AsyncSession, actor: User, channel_id: UUID
) -> tuple[Channel, Community, CommunityMember]:
    """404 se `actor` nao le o canal; 403 se o le mas nao modera a comunidade."""
    channel, community, membership = await get_readable_channel(session, actor, channel_id)
    if not policy.can_moderate(role=active_role(membership)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, MODERATION_ONLY)
    return channel, community, membership


async def _lock_moderated(
    session: AsyncSession, actor: User, channel_id: UUID, people: Collection[UUID] = ()
) -> tuple[Channel, Community, CommunityMember]:
    """`_get_moderated` com a comunidade travada ate o commit e tudo relido depois da trava.

    `people`: quem vai entrar em `channel_members`. A primeira conferencia, sem trava, impede
    que um estranho segure a linha de outras pessoas.
    """
    _, community, _ = await _get_moderated(session, actor, channel_id)
    if people:
        await lock_people(session, *people)
    await session.refresh(community, with_for_update={"key_share": True})
    return await _get_moderated(session, actor, channel_id)


# --- regras comuns ------------------------------------------------------------------------


def _eligible_members(community: Community):
    """Ids de quem pode estar num canal privado: membro ativo e, em publica, maior de idade."""
    return (
        select(CommunityMember.user_id)
        .join(User, User.id == CommunityMember.user_id)
        .where(
            CommunityMember.community_id == community.id,
            CommunityMember.status == "active",
            adult_filter() if community.visibility == "public" else true(),
        )
        .correlate(None)  # vale tambem dentro de uma consulta que ja leia `User`
    )


def member_readers(channel: Channel, community: Community):
    """Ids dos MEMBROS que leem o canal: `readable_channels` vista do canal (sem a previa)."""
    query = _eligible_members(community)
    if channel.visibility == "public":
        return query
    in_channel = select(ChannelMember.user_id).where(ChannelMember.channel_id == channel.id)
    return query.where(
        or_(CommunityMember.role == "admin", CommunityMember.user_id.in_(in_channel))
    )


async def _require_eligible(
    session: AsyncSession, community: Community, user_ids: set[UUID]
) -> None:
    """404 unico: usuario inexistente, de fora, pendente, banido ou menor em publica."""
    found = await session.scalars(
        _eligible_members(community).where(CommunityMember.user_id.in_(user_ids))
    )
    if set(found) != user_ids:
        raise HTTPException(status.HTTP_404_NOT_FOUND, MEMBER_NOT_FOUND)


def _live(community_id: UUID):
    return (
        select(func.count())
        .select_from(Channel)
        .where(Channel.community_id == community_id, Channel.deleted_at.is_(None))
    )


async def _claim_name(
    session: AsyncSession, community_id: UUID, name: str, own_id: UUID | None = None
) -> str:
    """A chave do nome, ou 409 se outro canal vivo ja a usa (mesmo um que `actor` nao le)."""
    key = fold_search(name)
    same = _live(community_id).where(Channel.name_key == key)
    if own_id is not None:
        same = same.where(Channel.id != own_id)
    if await session.scalar(same):
        raise _conflict("Ja existe um canal com este nome")
    return key


async def _set_members(session: AsyncSession, channel_id: UUID, user_ids: set[UUID]) -> None:
    """A lista do canal passa a ser exatamente `user_ids`."""
    await session.execute(delete(ChannelMember).where(ChannelMember.channel_id == channel_id))
    if user_ids:
        await session.execute(
            insert(ChannelMember), [{"channel_id": channel_id, "user_id": u} for u in user_ids]
        )


# --- criar, editar e apagar ---------------------------------------------------------------


async def create_channel(
    session: AsyncSession, actor: User, community_id: UUID, data: ChannelIn
) -> Channel:
    """Moderador ou admin. Quem cria um canal privado sempre entra nele."""
    inside = {actor.id, *(data.member_ids or [])}
    await require_moderator(session, actor, community_id)
    await lock_people(session, *inside)
    await lock_visible_community(session, actor, community_id)
    community, _ = await require_moderator(session, actor, community_id)
    if data.visibility == "private":
        await _require_eligible(session, community, inside)
    if await session.scalar(_live(community_id)) >= policy.MAX_CHANNELS:
        raise _conflict(f"Limite de {policy.MAX_CHANNELS} canais por comunidade atingido")
    channel = Channel(
        community_id=community_id,
        name=data.name,
        name_key=await _claim_name(session, community_id, data.name),
        topic=data.topic or None,
        visibility=data.visibility,
        created_by=actor.id,
    )
    session.add(channel)
    await session.flush()
    if data.visibility == "private":
        await _set_members(session, channel.id, inside)
    return channel


async def _make_private(
    session: AsyncSession, channel: Channel, community: Community, inside: set[UUID]
) -> None:
    """Fecha o canal e avisa cada membro que o lia e ficou de fora (admin continua lendo).

    Em comunidade publica, quem lia pela PREVIA sem ser membro tambem perde o acesso, mas nao ha
    lista de quem sao: o `changed` faz a entrega conferir a leitura de cada assinante.
    """
    await _require_eligible(session, community, inside)
    channel.visibility = "private"
    await _set_members(session, channel.id, inside)
    left_out = await session.scalars(
        _eligible_members(community)
        .where(CommunityMember.role != "admin", CommunityMember.user_id.not_in(inside))
        .order_by(CommunityMember.user_id)
    )
    for user_id in left_out.all():
        await events.revoke(session, user_id, channel.id)
    await events.changed(session, channel.id)


async def update_channel(
    session: AsyncSession, actor: User, channel_id: UUID, data: ChannelUpdate
) -> Channel:
    """Nome, topico e visibilidade. Quem fecha o canal sempre fica nele.

    Ao abrir, a lista e apagada: fechar de novo comeca do zero, sem devolver acesso a ninguem.
    """
    changes = data.model_dump(exclude_unset=True, exclude={"visibility", "member_ids"})
    inside = None if data.member_ids is None else {actor.id, *data.member_ids}
    channel, community, _ = await _lock_moderated(session, actor, channel_id, inside or ())
    if inside is not None and channel.visibility == "private":
        raise _conflict("O canal ja e privado: adicione ou remova pessoas uma a uma")
    if data.visibility == "private" and channel.visibility == "public" and inside is None:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Escolha quem fica no canal para torna-lo privado",
        )
    if "name" in changes:
        channel.name_key = await _claim_name(
            session, community.id, changes["name"], own_id=channel.id
        )
        channel.name = changes["name"]
    if "topic" in changes:
        channel.topic = changes["topic"] or None
    if inside is not None:
        await _make_private(session, channel, community, inside)
    elif data.visibility == "public" and channel.visibility == "private":
        channel.visibility = "public"
        await _set_members(session, channel.id, set())
    await session.flush()
    return channel


async def delete_channel(session: AsyncSession, actor: User, channel_id: UUID) -> None:
    """Exclusao logica, so de admin. O ultimo canal vivo fica, tenha o nome que tiver."""
    channel, community, membership = await _lock_moderated(session, actor, channel_id)
    if not policy.can_administer(role=active_role(membership)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, ADMIN_ONLY)
    if await session.scalar(_live(community.id)) <= 1:
        raise _conflict("A comunidade precisa de pelo menos um canal")
    channel.deleted_at = clock.utcnow()
    await session.flush()
    await events.changed(session, channel.id)  # a reconferencia encerra as assinaturas


# --- membros de canal privado -------------------------------------------------------------


async def list_channel_members(
    session: AsyncSession, viewer: User, channel_id: UUID
) -> ChannelMembersOut:
    """Quem esta no canal privado, sem bloqueados em nenhum dos sentidos. Os admins que o leem
    sem estar nele nao aparecem."""
    channel, community, _ = await get_readable_channel(session, viewer, channel_id)
    if channel.visibility == "public":
        return ChannelMembersOut(items=[], public=True)
    query = (
        select(User)
        .join(ChannelMember, ChannelMember.user_id == User.id)
        .where(ChannelMember.channel_id == channel.id, User.id.in_(_eligible_members(community)))
        .order_by(ChannelMember.created_at, User.id)
    )
    if hidden := await blocked_ids(session, viewer.id):
        query = query.where(User.id.not_in(hidden))
    return ChannelMembersOut(
        items=[
            ChannelMemberOut(id=u.id, username=u.username, display_name=u.display_name)
            for u in await session.scalars(query)
        ],
        public=False,
    )


async def _lock_private(
    session: AsyncSession, actor: User, channel_id: UUID, user_id: UUID
) -> tuple[Channel, ChannelMember | None]:
    """O canal privado que `actor` modera, travado, e a linha de `user_id` nele (se houver)."""
    channel, community, _ = await _lock_moderated(session, actor, channel_id, (user_id,))
    if channel.visibility == "public":
        raise _conflict("Todos os membros da comunidade ja leem este canal")
    await _require_eligible(session, community, {user_id})
    return channel, await session.get(ChannelMember, (channel_id, user_id), populate_existing=True)


async def add_channel_member(
    session: AsyncSession, actor: User, channel_id: UUID, user_id: UUID
) -> None:
    """Repetir nao muda nada."""
    channel, existing = await _lock_private(session, actor, channel_id, user_id)
    if existing is None:
        session.add(ChannelMember(channel_id=channel.id, user_id=user_id))
        await session.flush()


async def remove_channel_member(
    session: AsyncSession, actor: User, channel_id: UUID, user_id: UUID
) -> None:
    """404 se a pessoa nao esta no canal. O aviso so vai para quem de fato perde a leitura: o
    admin continua lendo todos."""
    channel, existing = await _lock_private(session, actor, channel_id, user_id)
    if existing is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, MEMBER_NOT_FOUND)
    await session.delete(existing)
    await session.flush()
    is_admin = await session.scalar(
        select(CommunityMember.role == "admin").where(
            CommunityMember.community_id == channel.community_id,
            CommunityMember.user_id == user_id,
        )
    )
    if not is_admin:
        await events.revoke(session, user_id, channel_id)
