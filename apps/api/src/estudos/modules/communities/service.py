"""Criar, ler, listar, editar e apagar comunidades (Fase 5).

Toda leitura passa por `visibility` e todo `CommunityOut` sai de `build_community_outs`.
As funcoes de papel de `policy` recebem sempre `active_role(vinculo)`, nunca o papel da linha.
"""

from collections.abc import Sequence
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import and_, func, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.pagination import decode_cursor, encode_cursor
from estudos.core.text import LIKE_ESCAPE, escape_like, normalize_search
from estudos.modules.communities import policy
from estudos.modules.communities.models import Channel, ChannelMember, Community, CommunityMember
from estudos.modules.communities.schemas import (
    ChannelRef,
    CommunityDetail,
    CommunityIn,
    CommunityOut,
    CommunityPage,
    CommunityUpdate,
)
from estudos.modules.communities.visibility import (
    COMMUNITY_NOT_FOUND,
    active_role,
    get_visible_community,
    membership_is,
    visible_communities,
)
from estudos.modules.files.models import File
from estudos.modules.files.service import FILE_IN_USE, get_owned_file, in_use
from estudos.modules.profiles.policy import can_participate
from estudos.modules.profiles.service import require_participation
from estudos.modules.users import clock
from estudos.modules.users.models import User
from estudos.modules.users.policy import is_restricted_minor

PAGE_SIZE = 20
SEARCH_TEXT_MAX = 200  # tamanho da coluna `communities.search_text`
DEFAULT_CHANNEL = "Geral"
ADMIN_ONLY = "So um administrador da comunidade pode fazer isso"


def _fold(text: str) -> str:
    """Normalizado para a busca e com os espacos repetidos reduzidos a um."""
    return " ".join(normalize_search(text).split())


def _search_text(name: str, description: str | None) -> str:
    return _fold(f"{name} {description or ''}")[:SEARCH_TEXT_MAX]


async def lock_user_communities(session: AsyncSession, user_id: UUID) -> None:
    """Serializa, ate o commit, o que conta comunidades do usuario (criadas e participacoes).

    Sem isto, requisicoes simultaneas leem a mesma contagem e passam todas do teto. Quem trava
    tambem um arquivo trava o arquivo ANTES (ordem unica, sem deadlock).
    """
    await session.execute(
        select(func.pg_advisory_xact_lock(func.hashtextextended(f"community:{user_id}", 0)))
    )


async def _check_owned_limit(session: AsyncSession, user_id: UUID) -> None:
    """409 no teto de comunidades criadas (apagadas nao contam)."""
    owned = await session.scalar(
        select(func.count())
        .select_from(Community)
        .where(Community.created_by == user_id, Community.deleted_at.is_(None))
    )
    if owned >= policy.MAX_OWNED:
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"Voce ja criou {policy.MAX_OWNED} comunidades"
        )


async def check_membership_limit(session: AsyncSession, user_id: UUID) -> None:
    """409 no teto de participacoes ativas (apagadas nao contam). Exige `lock_user_communities`.

    A mensagem serve tambem para quem aprova o pedido de outra pessoa.
    """
    joined = await session.scalar(
        select(func.count())
        .select_from(CommunityMember)
        .join(Community, Community.id == CommunityMember.community_id)
        .where(
            CommunityMember.user_id == user_id,
            CommunityMember.status == "active",
            Community.deleted_at.is_(None),
        )
    )
    if joined >= policy.MAX_MEMBERSHIPS:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Limite de {policy.MAX_MEMBERSHIPS} comunidades por pessoa atingido",
        )


def _require_can_send_image(user: User) -> None:
    if not policy.can_send_image(restricted_minor=is_restricted_minor(user.birth_date)):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Imagem de comunidade so para maiores de 18 anos com data de nascimento informada",
        )


async def _claim_image(session: AsyncSession, user: User, file_id: UUID) -> None:
    """Confere e trava (ate o commit) a imagem: do proprio usuario, imagem e ainda sem uso."""
    _require_can_send_image(user)
    record = await get_owned_file(session, user, file_id, lock=True)
    if not record.mime.startswith("image/"):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "A imagem da comunidade precisa ser PNG, JPG ou WEBP",
        )
    if await session.scalar(select(File.id).where(File.id == record.id, in_use())):
        raise HTTPException(status.HTTP_409_CONFLICT, FILE_IN_USE)


async def create_community(session: AsyncSession, user: User, data: CommunityIn) -> Community:
    """Cria a comunidade, o vinculo `admin` de quem cria e o canal publico `Geral`.

    Participacao e idade sao conferidas DEPOIS da trava, com o usuario relido: `PATCH /me` que o
    torna menor toma a mesma trava, entao um menor nunca fica como admin de publica.
    """
    if data.image_file_id is not None:
        await _claim_image(session, user, data.image_file_id)
    await lock_user_communities(session, user.id)
    await session.refresh(user)
    if data.visibility == "public":
        require_participation(user, "criar uma comunidade publica")
    if data.image_file_id is not None:
        _require_can_send_image(user)
    await _check_owned_limit(session, user.id)
    await check_membership_limit(session, user.id)
    community = Community(
        name=data.name,
        description=data.description or None,
        category=data.category,
        visibility=data.visibility,
        join_policy=data.join_policy,
        image_file_id=data.image_file_id,
        created_by=user.id,
        search_text=_search_text(data.name, data.description),
    )
    session.add(community)
    await session.flush()
    session.add_all(
        [
            CommunityMember(
                community_id=community.id, user_id=user.id, role="admin", status="active"
            ),
            Channel(
                community_id=community.id,
                name=DEFAULT_CHANNEL,
                name_key=normalize_search(DEFAULT_CHANNEL),
                visibility="public",
                created_by=user.id,
            ),
        ]
    )
    await session.flush()
    return community


# --- leitura ------------------------------------------------------------------------------


async def build_community_outs(
    session: AsyncSession, viewer: User, communities: Sequence[Community]
) -> list[CommunityOut]:
    """`CommunityOut` de cada comunidade, na ordem recebida, em UMA consulta.

    Defesa em profundidade: repete `visible_communities` e descarta o que nao for visivel.
    """
    ids = [c.id for c in communities]
    if not ids:
        return []
    members = (
        select(func.count())
        .select_from(CommunityMember)
        .where(CommunityMember.community_id == Community.id, CommunityMember.status == "active")
        .correlate(Community)
        .scalar_subquery()
    )
    rows = await session.execute(
        select(Community.id, members, CommunityMember)
        .outerjoin(
            CommunityMember,
            and_(
                CommunityMember.community_id == Community.id,
                CommunityMember.user_id == viewer.id,
            ),
        )
        .where(Community.id.in_(ids), visible_communities(viewer))
    )
    extra = {community_id: (count, mine) for community_id, count, mine in rows}
    out = []
    for c in communities:
        if c.id not in extra:
            continue
        count, mine = extra[c.id]
        out.append(
            CommunityOut(
                id=c.id,
                name=c.name,
                description=c.description,
                category=c.category,
                visibility=c.visibility,
                join_policy=c.join_policy,
                image_file_id=c.image_file_id,
                member_count=count,
                my_role=active_role(mine),
                my_status=mine.status if mine else None,
            )
        )
    return out


async def build_community_out(
    session: AsyncSession, viewer: User, community: Community
) -> CommunityOut:
    """Uma so. 404 se ela deixou de ser visivel entre a leitura e a montagem (corrida)."""
    outs = await build_community_outs(session, viewer, [community])
    if not outs:
        raise HTTPException(status.HTTP_404_NOT_FOUND, COMMUNITY_NOT_FOUND)
    return outs[0]


async def _readable_channels(
    session: AsyncSession, viewer: User, community: Community, membership: CommunityMember | None
) -> list[ChannelRef]:
    in_channel = (
        select(ChannelMember.user_id)
        .where(ChannelMember.channel_id == Channel.id, ChannelMember.user_id == viewer.id)
        .correlate(Channel)
        .exists()
    )
    rows = await session.execute(
        select(Channel, in_channel)
        .where(Channel.community_id == community.id, Channel.deleted_at.is_(None))
        .order_by(Channel.created_at, Channel.id)
    )
    return [
        ChannelRef(
            id=channel.id, name=channel.name, topic=channel.topic, visibility=channel.visibility
        )
        for channel, is_in in rows
        if policy.can_read_channel(
            visibility=community.visibility,
            status=membership.status if membership else None,
            role=active_role(membership),
            channel_visibility=channel.visibility,
            in_channel=is_in,
            viewer_participates=can_participate(viewer.birth_date, viewer.username),
            restricted_minor=is_restricted_minor(viewer.birth_date),
        )
    ]


async def read_community(
    session: AsyncSession, viewer: User, community_id: UUID
) -> CommunityDetail:
    community, membership = await get_visible_community(session, viewer, community_id)
    out = await build_community_out(session, viewer, community)
    channels = await _readable_channels(session, viewer, community, membership)
    return CommunityDetail(**out.model_dump(), channels=channels)


async def _with_my_status(session: AsyncSession, viewer: User, member_status: str):
    """Visiveis em que o meu vinculo tem este estado, da entrada mais recente a mais antiga."""
    query = (
        select(Community)
        .join(CommunityMember, CommunityMember.community_id == Community.id)
        .where(
            CommunityMember.user_id == viewer.id,
            CommunityMember.status == member_status,
            visible_communities(viewer),
        )
        .order_by(CommunityMember.created_at.desc(), Community.id.desc())
    )
    return list(await session.scalars(query))


async def list_mine(session: AsyncSession, viewer: User) -> list[Community]:
    """Onde sou membro ativo (no maximo `MAX_MEMBERSHIPS`: sem paginacao)."""
    return await _with_my_status(session, viewer, "active")


async def list_pending(session: AsyncSession, viewer: User) -> list[Community]:
    """Publicas em que pedi para entrar e ainda nao houve resposta."""
    return await _with_my_status(session, viewer, "pending")


async def discover(
    session: AsyncSession, viewer: User, q: str | None, cursor: str | None
) -> CommunityPage:
    """Publicas de que nao sou membro nem fui banido, mais novas primeiro, 20 por pagina.

    Pedido pendente continua na lista (com `my_status`). `q` vazio e o mesmo que sem filtro.
    """
    if not can_participate(viewer.birth_date, viewer.username):
        return CommunityPage(items=[])
    query = select(Community).where(
        Community.visibility == "public",
        visible_communities(viewer),
        ~membership_is(viewer, "active"),
    )
    if term := _fold(q or ""):
        query = query.where(
            Community.search_text.ilike(f"%{escape_like(term)}%", escape=LIKE_ESCAPE)
        )
    if cursor is not None:
        query = query.where(
            tuple_(Community.created_at, Community.id) < tuple_(*decode_cursor(cursor))
        )
    query = query.order_by(Community.created_at.desc(), Community.id.desc()).limit(PAGE_SIZE + 1)
    rows = list(await session.scalars(query))
    page = rows[:PAGE_SIZE]
    return CommunityPage(
        items=await build_community_outs(session, viewer, page),
        next_cursor=(
            encode_cursor(page[-1].created_at, page[-1].id) if len(rows) > PAGE_SIZE else None
        ),
    )


# --- editar e apagar ----------------------------------------------------------------------


async def lock_visible_community(
    session: AsyncSession, viewer: User, community_id: UUID
) -> tuple[Community, CommunityMember | None]:
    """Como `get_visible_community`, com a comunidade travada ate o commit e tudo relido depois
    da trava: apagada, rebaixado ou banido durante a espera ja aparecem.

    A trava (que nao impede entradas livres nem mensagens) serializa edicao, exclusao e tudo o
    que muda papeis ou tira gente.
    """
    community, _ = await get_visible_community(session, viewer, community_id)
    await session.refresh(community, with_for_update={"key_share": True})
    return await get_visible_community(session, viewer, community_id)


async def _get_administered(session: AsyncSession, actor: User, community_id: UUID) -> Community:
    """A comunidade, travada ate o commit. 404 se `actor` nao a ve; 403 se nao e admin ativo."""
    community, membership = await lock_visible_community(session, actor, community_id)
    if not policy.can_administer(role=active_role(membership)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, ADMIN_ONLY)
    return community


async def update_community(
    session: AsyncSession, actor: User, community_id: UUID, data: CommunityUpdate
) -> Community:
    community = await _get_administered(session, actor, community_id)
    changes = data.model_dump(exclude_unset=True)
    if "join_policy" in changes and community.visibility == "private":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Comunidade privada so aceita entrada por convite",
        )
    if "description" in changes:
        changes["description"] = changes["description"] or None
    image = changes.get("image_file_id")
    # Repetir a imagem atual nao e um uso novo (ela pode ser de outro administrador).
    if image is not None and image != community.image_file_id:
        await _claim_image(session, actor, image)
    for field, value in changes.items():
        setattr(community, field, value)
    community.search_text = _search_text(community.name, community.description)
    await session.flush()
    return community


async def delete_community(session: AsyncSession, actor: User, community_id: UUID) -> None:
    """Exclusao logica: a comunidade some para todos, inclusive para quem apagou."""
    community = await _get_administered(session, actor, community_id)
    community.deleted_at = clock.utcnow()
    await session.flush()
