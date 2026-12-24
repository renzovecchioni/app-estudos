"""Porta UNICA de leitura de comunidades: o SQL de `policy.can_see_community`.

Toda rota que le ou age sobre uma comunidade usa `visible_communities` (listas, imagem) ou
`get_visible_community` (uma por id). A paridade com a regra pura e testada no produto
cartesiano completo em `tests/test_community_visibility_parity.py`: mudou uma, muda a outra.
"""

from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import ColumnElement, and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.modules.communities.models import Community, CommunityMember
from estudos.modules.profiles.policy import can_participate
from estudos.modules.users.models import User
from estudos.modules.users.policy import is_restricted_minor

# Mesma mensagem para inexistente, apagada, privada alheia, pedido pendente, banido e menor.
COMMUNITY_NOT_FOUND = "Comunidade nao encontrada"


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
