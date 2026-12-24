"""Convites por `username` exato: convidar, listar os meus, responder e revogar (Fase 5).

Ordem das travas: a de `members` (primeiro a trava por usuario do CONVIDADO, depois a comunidade).
Todo caminho que cria ou muda um convite segura a trava do convidado, entao o convite lido depois
dela nao muda ate o commit e dois convites iguais nunca disputam `uq_invitations_one_pending`.
"""

from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import ColumnElement, and_, func, select, true
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.modules.communities import policy
from estudos.modules.communities.members import activate_member, require_moderator
from estudos.modules.communities.models import Community, CommunityMember, Invitation
from estudos.modules.communities.schemas import InvitationOut
from estudos.modules.communities.service import lock_user_communities, lock_visible_community
from estudos.modules.communities.visibility import (
    COMMUNITY_NOT_FOUND,
    active_role,
    get_membership,
    membership_is,
    visible_communities,
)
from estudos.modules.profiles.policy import can_participate
from estudos.modules.profiles.service import blocked_ids, is_blocked_between
from estudos.modules.users import clock
from estudos.modules.users.models import User
from estudos.modules.users.policy import is_restricted_minor
from estudos.modules.users.schemas import USERNAME_RE

INBOX_LIMIT = 100  # os mais recentes; responder abre lugar para os seguintes
INVITATION_NOT_FOUND = "Convite nao encontrado"


def _not_found(detail: str = INVITATION_NOT_FOUND) -> HTTPException:
    return HTTPException(status.HTTP_404_NOT_FOUND, detail)


async def _lock_community(session: AsyncSession, community_id: UUID) -> None:
    """Trava a comunidade para quem pode nao ve-la (o convidado). Sem conferir nada."""
    await session.get(
        Community, community_id, populate_existing=True, with_for_update={"key_share": True}
    )


async def _lock_people(session: AsyncSession, *user_ids: UUID) -> None:
    """Rele as pessoas e antecipa a trava que as FKs do convite tomariam no INSERT.

    `PATCH /me` que troca o `username` segura a linha do usuario e pode ainda esperar por uma
    comunidade: esperar por essa linha ja segurando a comunidade seria um deadlock.
    """
    await session.execute(
        select(User)
        .where(User.id.in_(user_ids))
        .order_by(User.id)
        .with_for_update(read=True, key_share=True)
        .execution_options(populate_existing=True)
    )


async def _can_be_invited(
    session: AsyncSession, actor: User, target: User, community: Community, role: str | None
) -> bool:
    if not policy.can_invite(
        inviter_role=role,
        invitee_restricted_minor=is_restricted_minor(target.birth_date),
        community_visibility=community.visibility,
    ):
        return False
    membership = await get_membership(session, community.id, target.id)
    if membership is not None and membership.status in ("active", "banned"):
        return False
    return not await is_blocked_between(session, actor.id, target.id)


async def invite(
    session: AsyncSession, actor: User, community_id: UUID, username: str
) -> Invitation:
    """Convida, ou devolve o convite pendente que ja existe (mesmo feito por outra pessoa).

    Se o existente nao pode mais ser aceito (quem convidou perdeu o poder ou tem bloqueio com o
    alvo), ele e revogado e `actor` passa a ser quem convida.

    Quem nao modera recebe 403 antes de qualquer consulta sobre o alvo. Todo alvo que nao pode
    ser convidado (inexistente, nome malformado, bloqueado, ja membro, banido, menor em publica)
    recebe o mesmo 404 de uma comunidade que `actor` nao ve.
    """
    await require_moderator(session, actor, community_id)
    username = username.strip().lower()
    target = None
    if USERNAME_RE.fullmatch(username):
        target = await session.scalar(select(User).where(User.username == username))
    if target is None:
        raise _not_found(COMMUNITY_NOT_FOUND)
    await lock_user_communities(session, target.id)
    await _lock_people(session, actor.id, target.id)
    await lock_visible_community(session, actor, community_id)
    community, mine = await require_moderator(session, actor, community_id)
    if target.username != username or not await _can_be_invited(
        session, actor, target, community, active_role(mine)
    ):
        raise _not_found(COMMUNITY_NOT_FOUND)
    pending = select(Invitation).where(
        Invitation.community_id == community_id, Invitation.status == "pending"
    )
    existing = await session.scalar(pending.where(Invitation.invitee_id == target.id))
    if existing is not None:
        if await _is_answerable(session, target, existing.id):
            return existing
        existing.status = "revoked"
        existing.responded_at = clock.utcnow()
        await session.flush()  # antes do INSERT: so um pendente por convidado (indice unico)
    total = await session.scalar(select(func.count()).select_from(pending.subquery()))
    if total >= policy.MAX_PENDING_INVITES:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Esta comunidade ja tem {policy.MAX_PENDING_INVITES} convites sem resposta",
        )
    invitation = Invitation(
        community_id=community_id, inviter_id=actor.id, invitee_id=target.id, status="pending"
    )
    session.add(invitation)
    await session.flush()
    return invitation


async def _answerable(session: AsyncSession, viewer: User) -> ColumnElement[bool]:
    """Condicao sobre `Invitation` + `Community`: convites que `viewer` ve e pode responder.

    Definicao unica da lista e da resposta. Fora: comunidade apagada, quem ja e membro ou foi
    banido, bloqueio com quem convidou, publica para quem nao participa da rede (menor) e convite
    de quem nao e mais moderador ou admin ativo (volta a valer se a pessoa recuperar o papel).
    """
    hidden = await blocked_ids(session, viewer.id)
    inviter_moderates = (
        select(CommunityMember.user_id)
        .where(
            CommunityMember.community_id == Invitation.community_id,
            CommunityMember.user_id == Invitation.inviter_id,
            CommunityMember.status == "active",
            CommunityMember.role.in_(("admin", "moderator")),  # `policy.can_moderate`
        )
        .correlate(Invitation)
        .exists()
    )
    return and_(
        Invitation.invitee_id == viewer.id,
        Invitation.status == "pending",
        Community.deleted_at.is_(None),
        ~membership_is(viewer, "active", "banned"),
        inviter_moderates,
        Invitation.inviter_id.not_in(hidden) if hidden else true(),
        true()
        if can_participate(viewer.birth_date, viewer.username)
        else Community.visibility == "private",
    )


async def _is_answerable(session: AsyncSession, viewer: User, invitation_id: UUID) -> bool:
    """So vale ate o commit com a comunidade travada (papel e banimento mudam sob essa trava)."""
    found = await session.scalar(
        select(Invitation.id)
        .join(Community, Community.id == Invitation.community_id)
        .where(Invitation.id == invitation_id, await _answerable(session, viewer))
    )
    return found is not None


async def list_mine(session: AsyncSession, viewer: User) -> list[InvitationOut]:
    """Convites que recebi e ainda posso aceitar, do mais novo ao mais antigo."""
    found = await session.execute(
        select(Invitation, Community.name, User.username)
        .join(Community, Community.id == Invitation.community_id)
        .join(User, User.id == Invitation.inviter_id)
        .where(await _answerable(session, viewer))
        .order_by(Invitation.created_at.desc(), Invitation.id.desc())
        .limit(INBOX_LIMIT)
    )
    return [
        InvitationOut(
            id=invitation.id,
            community_id=invitation.community_id,
            community_name=name,
            inviter_username=username,
            created_at=invitation.created_at,
        )
        for invitation, name, username in found
    ]


async def respond(
    session: AsyncSession, viewer: User, invitation_id: UUID, accept: bool
) -> CommunityMember | None:
    """Aceita ou recusa e devolve o vinculo resultante.

    404: convite alheio, inexistente, revogado ou que nao esta mais em `list_mine`. 409: ja
    respondido, ou teto de participacoes (nesse caso o convite continua pendente).
    """
    await lock_user_communities(session, viewer.id)
    await session.refresh(viewer)  # pode ter virado menor enquanto esperavamos a trava
    invitation = await session.scalar(
        select(Invitation).where(
            Invitation.id == invitation_id,
            Invitation.invitee_id == viewer.id,
            Invitation.status != "revoked",
        )
    )
    if invitation is None:
        raise _not_found()
    if invitation.status != "pending":
        raise HTTPException(status.HTTP_409_CONFLICT, "Este convite ja foi respondido")
    await _lock_community(session, invitation.community_id)
    if not await _is_answerable(session, viewer, invitation_id):
        raise _not_found()
    if accept:
        # Marca o convite como aceito, como em qualquer outra forma de entrar.
        return await activate_member(session, invitation.community_id, viewer.id)
    invitation.status = "declined"
    invitation.responded_at = clock.utcnow()
    await session.flush()
    return await get_membership(session, invitation.community_id, viewer.id)


async def _get_revocable(session: AsyncSession, actor: User, invitation_id: UUID) -> Invitation:
    """O convite pendente que `actor` fez, ou da comunidade que administra; senao 404."""
    row = (
        await session.execute(
            select(Invitation, CommunityMember)
            .join(Community, Community.id == Invitation.community_id)
            .outerjoin(
                CommunityMember,
                and_(
                    CommunityMember.community_id == Community.id,
                    CommunityMember.user_id == actor.id,
                    visible_communities(actor),
                ),
            )
            .where(
                Invitation.id == invitation_id,
                Invitation.status == "pending",
                Community.deleted_at.is_(None),
            )
            .execution_options(populate_existing=True)
        )
    ).first()
    if row is None:
        raise _not_found()
    invitation, membership = row
    if invitation.inviter_id != actor.id and not policy.can_administer(
        role=active_role(membership)
    ):
        raise _not_found()
    return invitation


async def revoke(session: AsyncSession, actor: User, invitation_id: UUID) -> None:
    """Cancela um convite pendente. Ja respondido ou revogado: o mesmo 404 de um alheio."""
    # Primeiro sem trava: um estranho nao pode segurar a trava do convidado.
    invitation = await _get_revocable(session, actor, invitation_id)
    await lock_user_communities(session, invitation.invitee_id)
    await _lock_community(session, invitation.community_id)
    invitation = await _get_revocable(session, actor, invitation_id)
    invitation.status = "revoked"
    invitation.responded_at = clock.utcnow()
    await session.flush()
