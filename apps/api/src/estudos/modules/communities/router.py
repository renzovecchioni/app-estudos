from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, status
from pydantic import AfterValidator

from estudos.core.deps import CurrentUser, SessionDep
from estudos.core.ratelimit import rate_limit
from estudos.core.text import no_nul
from estudos.modules.communities import service
from estudos.modules.communities.schemas import (
    CommunityDetail,
    CommunityIn,
    CommunityOut,
    CommunityPage,
    CommunityUpdate,
)

router = APIRouter(prefix="/communities", tags=["communities"])


@router.post(
    "",
    response_model=CommunityOut,
    dependencies=[Depends(rate_limit("community", 5, 60))],
)
async def create_community(body: CommunityIn, user: CurrentUser, session: SessionDep):
    community = await service.create_community(session, user, body)
    return await service.build_community_out(session, user, community)


@router.get("", response_model=CommunityPage)
async def list_communities(
    user: CurrentUser,
    session: SessionDep,
    scope: Literal["mine", "discover"] = "mine",
    q: Annotated[str | None, Query(max_length=80), AfterValidator(no_nul)] = None,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
):
    """`q` e `cursor` so valem para `discover`; `mine` devolve tudo."""
    if scope == "discover":
        return await service.discover(session, user, q, cursor)
    active = await service.list_mine(session, user)
    pending = await service.list_pending(session, user)
    return CommunityPage(
        items=await service.build_community_outs(session, user, active),
        pending=await service.build_community_outs(session, user, pending),
    )


@router.get("/{community_id}", response_model=CommunityDetail)
async def get_community(community_id: UUID, user: CurrentUser, session: SessionDep):
    return await service.read_community(session, user, community_id)


@router.patch("/{community_id}", response_model=CommunityOut)
async def update_community(
    community_id: UUID, body: CommunityUpdate, user: CurrentUser, session: SessionDep
):
    community = await service.update_community(session, user, community_id, body)
    return await service.build_community_out(session, user, community)


@router.delete("/{community_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_community(community_id: UUID, user: CurrentUser, session: SessionDep):
    await service.delete_community(session, user, community_id)
