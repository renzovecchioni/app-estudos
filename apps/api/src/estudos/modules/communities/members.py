"""Vinculos de uma comunidade: entrar, pedir, aprovar, sair, papeis, remover e banir (Fase 5).

Quem sai, e removido, recusado ou desbanido fica SEM linha em `community_members`; so o banido
conserva a sua. Papel vale so em vinculo ativo (`visibility.active_role`).

Ordem das travas, unica em todo o modulo (sem deadlock):
1. `lock_user_communities` de quem ganha ou perde vinculos por conta propria, ou do CONVIDADO
   (nunca de quem convida) em tudo o que cria, responde ou revoga um convite;
2. `lock_people`: as linhas de `users` que o comando vai referenciar por FK (convite, criador e
   membros de canal), por id;
3. a linha da comunidade. E tambem a trava dos CANAIS: tudo o que grava `channels` ou
   `channel_members` a segura, entao limite, nome unico, ultimo canal e lista de membros nao
   mudam ate o commit. Quem travar tambem a linha de um canal o faz depois dela;
4. as linhas dos admins ativos, por `user_id`;
5. a linha do alvo;
6. as linhas de `invitations` do usuario da trava 1.
Enviar mensagem nao trava a comunidade: trava os arquivos anexados (antes de tudo), as pessoas do
item 2 e so entao, compartilhada, a propria linha de `community_members` (item 5).
Toda permissao e relida DEPOIS das travas: quem foi rebaixado enquanto esperava nao age mais.
"""

from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import case, delete, func, select, tuple_, update
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.pagination import decode_cursor, encode_cursor
from estudos.modules.communities import events, policy
from estudos.modules.communities.models import (
    Channel,
    ChannelMember,
    Community,
    CommunityMember,
    Invitation,
)
from estudos.modules.communities.schemas import (
    BanOut,
    MemberOut,
    MemberPage,
    MembershipOut,
    RequestOut,
)
from estudos.modules.communities.service import (
    ADMIN_ONLY,
    check_membership_limit,
    lock_user_communities,
    lock_visible_community,
)
from estudos.modules.communities.visibility import (
    COMMUNITY_NOT_FOUND,
    active_role,
    get_visible_community,
)
from estudos.modules.profiles.policy import can_participate
from estudos.modules.profiles.service import (
    adult_filter,
    blocked_ids,
    is_blocked_between,
    participant_filter,
)
from estudos.modules.users import clock
from estudos.modules.users.models import User
from estudos.modules.users.policy import is_restricted_minor

PAGE_SIZE = 20
REQUESTS_LIMIT = 100  # a fila mostra os mais antigos; responder abre lugar para os seguintes
BANS_LIMIT = 100
MODERATION_ONLY = "So a moderacao da comunidade pode fazer isso"
LAST_ADMIN = "Transfira a administracao ou apague a comunidade"
MEMBER_NOT_FOUND = "Membro nao encontrado"
REQUEST_NOT_FOUND = "Pedido nao encontrado"


def _not_found(detail: str) -> HTTPException:
    return HTTPException(status.HTTP_404_NOT_FOUND, detail)


def _forbidden(detail: str) -> HTTPException:
    return HTTPException(status.HTTP_403_FORBIDDEN, detail)


def membership_out(membership: CommunityMember | None) -> MembershipOut:
    """Estado do vinculo; `none` quando nao ha linha. O papel so sai de vinculo ativo."""
    return MembershipOut(
        status=membership.status if membership else "none", role=active_role(membership)
    )


async def _lock_membership(
    session: AsyncSession, community_id: UUID, user_id: UUID
) -> CommunityMember | None:
    """O vinculo atual, travado ate o commit (relido mesmo que ja esteja na sessao)."""
    return await session.scalar(
        select(CommunityMember)
        .where(CommunityMember.community_id == community_id, CommunityMember.user_id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


# --- ultimo administrador -----------------------------------------------------------------


def _active_admins(community_id: UUID):
    return select(CommunityMember.user_id).where(
        CommunityMember.community_id == community_id,
        CommunityMember.status == "active",
        CommunityMember.role == "admin",
    )


async def _lock_admins(session: AsyncSession, community_id: UUID) -> None:
    await session.execute(
        _active_admins(community_id).order_by(CommunityMember.user_id).with_for_update()
    )


async def _has_other_admin(session: AsyncSession, community_id: UUID, user_id: UUID) -> bool:
    """Ha admin ativo alem de `user_id`? So vale com as travas de admin ja tomadas."""
    other = await session.scalar(
        _active_admins(community_id).where(CommunityMember.user_id != user_id).limit(1)
    )
    return other is not None


async def _keep_an_admin(session: AsyncSession, target: CommunityMember) -> None:
    """409 se `target` e o ultimo admin ativo e esta prestes a deixar de ser."""
    if active_role(target) == "admin" and not await _has_other_admin(
        session, target.community_id, target.user_id
    ):
        raise HTTPException(status.HTTP_409_CONFLICT, LAST_ADMIN)


async def _lock_for_change(
    session: AsyncSession, actor: User, community_id: UUID
) -> CommunityMember | None:
    """Trava comunidade e admins e devolve o vinculo de `actor` relido depois delas."""
    await lock_visible_community(session, actor, community_id)
    await _lock_admins(session, community_id)
    _, membership = await get_visible_community(session, actor, community_id)
    return membership


# --- entrar e sair ------------------------------------------------------------------------


async def activate_member(
    session: AsyncSession, community_id: UUID, user_id: UUID, role: str = "member"
) -> CommunityMember:
    """UNICO ponto que torna alguem membro ativo (fora quem cria a comunidade).

    Toma a trava por usuario e rele a data de nascimento depois dela: quem esta virando menor
    em `PATCH /me` nao entra em publica. Banido, comunidade apagada e quem nao pode participar
    da publica recebem 404; o teto de participacoes, 409. Quem ja e ativo mantem o papel.
    Entrar, por qualquer caminho, encerra o convite pendente: senao quem fosse removido depois
    voltaria sozinho com ele.

    Quem chama ja conferiu a permissao e, se travar a comunidade, chamou
    `lock_user_communities` ANTES (ver a ordem no topo do modulo).
    """
    await lock_user_communities(session, user_id)
    user = await session.get(User, user_id, populate_existing=True)
    community = await session.get(Community, community_id, populate_existing=True)
    if (
        user is None
        or community is None
        or community.deleted_at is not None
        or (
            community.visibility == "public" and not can_participate(user.birth_date, user.username)
        )
    ):
        raise _not_found(COMMUNITY_NOT_FOUND)
    membership = await _lock_membership(session, community_id, user_id)
    if membership is not None and membership.status == "banned":
        raise _not_found(COMMUNITY_NOT_FOUND)
    if membership is not None and membership.status == "active":
        return membership
    await check_membership_limit(session, user_id)
    if membership is None:
        membership = CommunityMember(community_id=community_id, user_id=user_id)
        session.add(membership)
    membership.role = role
    membership.status = "active"
    membership.created_at = clock.utcnow()  # membro desde a entrada, nao desde o pedido
    await session.flush()
    await session.execute(
        update(Invitation)
        .where(
            Invitation.community_id == community_id,
            Invitation.invitee_id == user_id,
            Invitation.status == "pending",
        )
        .values(status="accepted", responded_at=clock.utcnow())
    )
    return membership


async def _pending_in(session: AsyncSession, community_id: UUID) -> int:
    """Pedidos que a moderacao pode responder: os de quem ainda participa da rede."""
    return await session.scalar(
        select(func.count())
        .select_from(CommunityMember)
        .join(User, User.id == CommunityMember.user_id)
        .where(
            CommunityMember.community_id == community_id,
            CommunityMember.status == "pending",
            participant_filter(),
        )
    )


async def _pending_of(session: AsyncSession, user_id: UUID) -> int:
    return await session.scalar(
        select(func.count())
        .select_from(CommunityMember)
        .join(Community, Community.id == CommunityMember.community_id)
        .where(
            CommunityMember.user_id == user_id,
            CommunityMember.status == "pending",
            Community.deleted_at.is_(None),
        )
    )


async def _request_membership(
    session: AsyncSession, viewer: User, community_id: UUID
) -> CommunityMember:
    """Grava o pedido de entrada. A trava da comunidade vale para o teto da fila."""
    await check_membership_limit(session, viewer.id)
    await lock_visible_community(session, viewer, community_id)
    if await _pending_of(session, viewer.id) >= policy.MAX_REQUESTS_PER_USER:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Voce ja tem {policy.MAX_REQUESTS_PER_USER} pedidos de entrada sem resposta",
        )
    if await _pending_in(session, community_id) >= policy.MAX_PENDING_REQUESTS:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Esta comunidade tem pedidos demais esperando resposta"
        )
    membership = CommunityMember(
        community_id=community_id,
        user_id=viewer.id,
        role="member",
        status="pending",
        created_at=clock.utcnow(),
    )
    session.add(membership)
    await session.flush()
    return membership


async def join(session: AsyncSession, viewer: User, community_id: UUID) -> CommunityMember:
    """Entra (`open`) ou pede para entrar (`approval`). Repetir devolve o estado atual."""
    await lock_user_communities(session, viewer.id)
    await session.refresh(viewer)  # pode ter virado menor enquanto esperavamos a trava
    community, membership = await get_visible_community(session, viewer, community_id)
    if active_role(membership) is not None:  # antes de `can_join`, que nega o ativo de privada
        return membership
    decision = policy.can_join(
        visibility=community.visibility,
        join_policy=community.join_policy,
        status=membership.status if membership else None,
        viewer_participates=can_participate(viewer.birth_date, viewer.username),
        restricted_minor=is_restricted_minor(viewer.birth_date),
    )
    if decision == "deny":
        raise _not_found(COMMUNITY_NOT_FOUND)
    if decision == "active":
        return await activate_member(session, community_id, viewer.id)
    return membership or await _request_membership(session, viewer, community_id)


async def _drop_channel_access(session: AsyncSession, community_id: UUID, user_id: UUID) -> None:
    """Tira a pessoa dos canais privados (senao ela os leria de novo ao voltar) e avisa."""
    channels = select(Channel.id).where(Channel.community_id == community_id)
    await session.execute(
        delete(ChannelMember).where(
            ChannelMember.user_id == user_id, ChannelMember.channel_id.in_(channels)
        )
    )
    await events.revoke_community(session, user_id, community_id)


async def _drop_member(session: AsyncSession, membership: CommunityMember) -> None:
    await session.delete(membership)
    await session.flush()
    await _drop_channel_access(session, membership.community_id, membership.user_id)


async def leave(session: AsyncSession, viewer: User, community_id: UUID) -> None:
    """Sai da comunidade ou cancela o proprio pedido. Sem vinculo em publica: nada a fazer."""
    membership = await _lock_for_change(session, viewer, community_id)
    if membership is None:
        return
    await _keep_an_admin(session, membership)
    await _drop_member(session, membership)


# --- listas -------------------------------------------------------------------------------


def person_fields(viewer: User, user: User) -> dict:
    """O que se mostra de alguem. A foto segue a regra do perfil (bloqueados ja sairam)."""
    show_avatar = user.id == viewer.id or (
        can_participate(user.birth_date, user.username) and user.profile_visibility != "private"
    )
    return {
        "id": user.id,
        "username": user.username,
        "display_name": user.display_name,
        "avatar_file_id": user.avatar_file_id if show_avatar else None,
    }


async def list_members(
    session: AsyncSession, viewer: User, community_id: UUID, cursor: str | None
) -> MemberPage:
    """Membros ativos, do mais antigo ao mais novo, sem bloqueados em nenhum dos sentidos."""
    await get_visible_community(session, viewer, community_id)
    query = (
        select(User, CommunityMember.role, CommunityMember.created_at)
        .join(CommunityMember, CommunityMember.user_id == User.id)
        .where(CommunityMember.community_id == community_id, CommunityMember.status == "active")
    )
    if hidden := await blocked_ids(session, viewer.id):
        query = query.where(User.id.not_in(hidden))
    if cursor is not None:
        query = query.where(
            tuple_(CommunityMember.created_at, User.id) > tuple_(*decode_cursor(cursor))
        )
    query = query.order_by(CommunityMember.created_at, User.id).limit(PAGE_SIZE + 1)
    rows = (await session.execute(query)).all()
    page = rows[:PAGE_SIZE]
    return MemberPage(
        items=[
            MemberOut(**person_fields(viewer, user), role=role, joined_at=joined_at)
            for user, role, joined_at in page
        ],
        next_cursor=(
            encode_cursor(page[-1].created_at, page[-1].User.id) if len(rows) > PAGE_SIZE else None
        ),
    )


async def require_moderator(
    session: AsyncSession, actor: User, community_id: UUID
) -> tuple[Community, CommunityMember]:
    """A comunidade e o vinculo de `actor`. 404 se ele nao a ve; 403 se nao a modera."""
    community, membership = await get_visible_community(session, actor, community_id)
    if not policy.can_moderate(role=active_role(membership)):
        raise _forbidden(MODERATION_ONLY)
    return community, membership


async def list_requests(session: AsyncSession, actor: User, community_id: UUID) -> list[RequestOut]:
    """Os `REQUESTS_LIMIT` pedidos mais antigos que `actor` pode responder."""
    await require_moderator(session, actor, community_id)
    query = (
        select(User, CommunityMember.created_at)
        .join(CommunityMember, CommunityMember.user_id == User.id)
        .where(
            CommunityMember.community_id == community_id,
            CommunityMember.status == "pending",
            participant_filter(),
        )
        .order_by(CommunityMember.created_at, User.id)
        .limit(REQUESTS_LIMIT)
    )
    if hidden := await blocked_ids(session, actor.id):
        query = query.where(User.id.not_in(hidden))
    return [
        RequestOut(**person_fields(actor, user), requested_at=requested_at)
        for user, requested_at in await session.execute(query)
    ]


async def list_bans(session: AsyncSession, actor: User, community_id: UUID) -> list[BanOut]:
    """Os `BANS_LIMIT` banidos de vinculo mais antigo (a data do banimento nao e guardada).

    Inclui quem tem bloqueio com `actor`: a moderacao precisa ver todos para poder desbanir.
    """
    await require_moderator(session, actor, community_id)
    found = await session.scalars(
        select(User)
        .join(CommunityMember, CommunityMember.user_id == User.id)
        .where(CommunityMember.community_id == community_id, CommunityMember.status == "banned")
        .order_by(CommunityMember.created_at, User.id)
        .limit(BANS_LIMIT)
    )
    return [BanOut(id=u.id, username=u.username, display_name=u.display_name) for u in found]


async def answer_request(
    session: AsyncSession, actor: User, community_id: UUID, user_id: UUID, accept: bool
) -> CommunityMember | None:
    """Aprova (devolve o vinculo) ou recusa (apaga o pedido e devolve `None`).

    Aprovar quem ja e membro nao muda nada. Sem pedido, banido, bloqueado ou quem nao participa
    mais da rede: o mesmo 404.
    """
    # Primeiro sem trava: quem nao modera nao pode segurar a trava de outra pessoa.
    await require_moderator(session, actor, community_id)
    await lock_user_communities(session, user_id)
    await lock_visible_community(session, actor, community_id)
    await require_moderator(session, actor, community_id)
    target = await _lock_membership(session, community_id, user_id)
    if target is None or await is_blocked_between(session, actor.id, user_id):
        raise _not_found(REQUEST_NOT_FOUND)
    if accept and target.status == "active":
        return target
    if target.status != "pending":
        raise _not_found(REQUEST_NOT_FOUND)
    if not accept:
        await session.delete(target)
        await session.flush()
        return None
    user = await session.get(User, user_id, populate_existing=True)
    if not can_participate(user.birth_date, user.username):
        raise _not_found(REQUEST_NOT_FOUND)
    return await activate_member(session, community_id, user_id)


# --- papeis, remover e banir --------------------------------------------------------------


async def _revoke_admin_only_channels(
    session: AsyncSession, community_id: UUID, user_id: UUID
) -> None:
    """Quem deixa de ser admin perde os canais privados que so lia por ser admin."""
    lost = await session.scalars(
        select(Channel.id)
        .where(
            Channel.community_id == community_id,
            Channel.visibility == "private",
            Channel.deleted_at.is_(None),
            ~select(ChannelMember.user_id)
            .where(ChannelMember.channel_id == Channel.id, ChannelMember.user_id == user_id)
            .correlate(Channel)
            .exists(),
        )
        .order_by(Channel.id)
    )
    for channel_id in lost.all():
        await events.revoke(session, user_id, channel_id)


async def change_role(
    session: AsyncSession, actor: User, community_id: UUID, user_id: UUID, role: str
) -> CommunityMember:
    """So admin, nunca o proprio papel (422; 409 se for o ultimo admin se rebaixando)."""
    mine = await _lock_for_change(session, actor, community_id)
    if not policy.can_administer(role=active_role(mine)):
        raise _forbidden(ADMIN_ONLY)
    if user_id == actor.id:
        if role != "admin":
            await _keep_an_admin(session, mine)
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "Voce nao pode mudar o proprio papel"
        )
    target = await _lock_membership(session, community_id, user_id)
    if active_role(target) is None:
        raise _not_found(MEMBER_NOT_FOUND)
    if not policy.can_change_role(
        actor_role=active_role(mine), target_role=target.role, new_role=role, is_self=False
    ):
        raise _forbidden(ADMIN_ONLY)
    if role != "admin":
        await _keep_an_admin(session, target)
    was_admin = target.role == "admin"
    target.role = role
    await session.flush()
    if was_admin and role != "admin":
        await _revoke_admin_only_channels(session, community_id, user_id)
    return target


async def _expellable(
    session: AsyncSession, actor: User, community_id: UUID, user_id: UUID, *statuses: str
) -> CommunityMember:
    """O vinculo travado que `actor` pode remover ou banir, em um dos `statuses`.

    O bloqueio entre as pessoas nao conta aqui: bloquear a moderacao nao protege dela.
    """
    mine = await _lock_for_change(session, actor, community_id)
    actor_role = active_role(mine)
    if not policy.can_moderate(role=actor_role):
        raise _forbidden(MODERATION_ONLY)
    is_self = user_id == actor.id
    if is_self:
        await _keep_an_admin(session, mine)
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "Para deixar a comunidade, use a opcao de sair"
        )
    target = await _lock_membership(session, community_id, user_id)
    if target is None or target.status not in statuses:
        raise _not_found(MEMBER_NOT_FOUND)
    # Pedido pendente e banido nao tem papel: valem como `member`.
    target_role = active_role(target) or "member"
    if not policy.can_remove_member(
        actor_role=actor_role, target_role=target_role, is_self=is_self
    ):
        raise _forbidden("Seu papel nao permite remover esta pessoa")
    await _keep_an_admin(session, target)
    return target


async def remove_member(
    session: AsyncSession, actor: User, community_id: UUID, user_id: UUID
) -> None:
    """Tira um membro ativo, que pode voltar pelas regras normais de entrada."""
    await _drop_member(session, await _expellable(session, actor, community_id, user_id, "active"))


async def ban(
    session: AsyncSession, actor: User, community_id: UUID, user_id: UUID
) -> CommunityMember:
    """Bane um membro ou quem pediu para entrar. Repetir nao muda nada."""
    target = await _expellable(session, actor, community_id, user_id, "active", "pending", "banned")
    if target.status != "banned":
        target.status = "banned"
        target.role = "member"
        await session.flush()
        await _drop_channel_access(session, community_id, user_id)
    return target


async def unban(session: AsyncSession, actor: User, community_id: UUID, user_id: UUID) -> None:
    """So admin. Apaga a linha: a pessoa volta a ser um visitante e pode entrar de novo."""
    mine = await _lock_for_change(session, actor, community_id)
    if not policy.can_administer(role=active_role(mine)):
        raise _forbidden(ADMIN_ONLY)
    target = await _lock_membership(session, community_id, user_id)
    if target is None or target.status != "banned":
        raise _not_found(MEMBER_NOT_FOUND)
    await session.delete(target)
    await session.flush()


# --- virar menor restrito -----------------------------------------------------------------


async def _hand_over(session: AsyncSession, community: Community) -> None:
    """Sem admin ativo: assume o adulto ativo mais antigo (moderador antes de membro); sem
    ninguem, a comunidade e apagada (exclusao logica)."""
    successor = await session.scalar(
        select(CommunityMember)
        .join(User, User.id == CommunityMember.user_id)
        .where(
            CommunityMember.community_id == community.id,
            CommunityMember.status == "active",
            adult_filter(),
        )
        .order_by(
            case((CommunityMember.role == "moderator", 0), else_=1),
            CommunityMember.created_at,
            CommunityMember.user_id,
        )
        .limit(1)
        .with_for_update(of=CommunityMember)
        .execution_options(populate_existing=True)
    )
    if successor is None:
        community.deleted_at = clock.utcnow()
        await session.flush()
        await events.community_deleted(session, community.id)
    else:
        successor.role = "admin"
        await session.flush()


async def leave_public_communities(session: AsyncSession, user: User) -> None:
    """Quem vira menor restrito sai de TODAS as publicas; nas privadas nada muda.

    Apaga vinculos ativos e pedidos, descarta convites recebidos e passa a administracao quando
    era o ultimo admin. O banimento fica: quem foi banido nao volta por ter mudado a data.
    Quem chama ja tomou `lock_user_communities` ANTES de gravar qualquer coisa do usuario.
    """
    public = select(Community.id).where(Community.visibility == "public")
    community_ids = await session.scalars(
        select(CommunityMember.community_id)
        .where(
            CommunityMember.user_id == user.id,
            CommunityMember.status != "banned",
            CommunityMember.community_id.in_(public),
        )
        .order_by(CommunityMember.community_id)  # ordem unica: duas saidas juntas nao travam
    )
    for community_id in community_ids.all():
        community = await session.get(
            Community,
            community_id,
            populate_existing=True,
            with_for_update={"key_share": True},
        )
        await _lock_admins(session, community_id)
        membership = await _lock_membership(session, community_id, user.id)
        if membership is None or membership.status == "banned":  # mudou durante a espera
            continue
        was_admin = active_role(membership) == "admin"
        await _drop_member(session, membership)
        if (
            was_admin
            and community.deleted_at is None
            and not await _has_other_admin(session, community_id, user.id)
        ):
            await _hand_over(session, community)
    # Por ultimo, na ordem das travas. Nenhum convite novo surge: exigiria a trava do usuario.
    await session.execute(
        update(Invitation)
        .where(
            Invitation.invitee_id == user.id,
            Invitation.status == "pending",
            Invitation.community_id.in_(public),
        )
        .values(status="revoked", responded_at=clock.utcnow())
    )
