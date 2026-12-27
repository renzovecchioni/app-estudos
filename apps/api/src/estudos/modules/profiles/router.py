from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import select

from estudos.core.deps import CurrentUser, SessionDep
from estudos.core.ratelimit import rate_limit, user_rate_limit
from estudos.modules.profiles import service
from estudos.modules.profiles.models import Block
from estudos.modules.profiles.schemas import (
    BlockedUser,
    FollowState,
    PersonOut,
    PersonPage,
    PublicProfile,
)
from estudos.modules.users.models import User

router = APIRouter()
blocks_router = APIRouter(prefix="/blocks", tags=["blocks"])
follows_router = APIRouter(tags=["follows"])
profiles_router = APIRouter(prefix="/profiles", tags=["profiles"])

# Um limite so para seguir, deixar de seguir e responder pedidos (por IP).
_follow_limit = Depends(rate_limit("follow", 30, 60))


@blocks_router.get("", response_model=list[BlockedUser])
async def list_blocks(user: CurrentUser, session: SessionDep):
    # So os bloqueios que EU fiz: nunca revela quem me bloqueou.
    rows = await session.scalars(
        select(User)
        .join(Block, Block.blocked_id == User.id)
        .where(Block.blocker_id == user.id)
        .order_by(Block.created_at.desc(), User.id)
    )
    return list(rows)


@blocks_router.put("/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def block_user(user_id: UUID, user: CurrentUser, session: SessionDep):
    if user_id == user.id:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "Voce nao pode bloquear a si mesmo"
        )
    if await session.get(User, user_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Usuario nao encontrado")
    await service.block(session, user.id, user_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@blocks_router.delete("/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def unblock_user(user_id: UUID, user: CurrentUser, session: SessionDep):
    await service.unblock(session, user.id, user_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@follows_router.put(
    "/profiles/{username}/follow", response_model=FollowState, dependencies=[_follow_limit]
)
async def follow_user(username: str, user: CurrentUser, session: SessionDep):
    return {"status": await service.follow(session, user, username)}


@follows_router.delete(
    "/profiles/{username}/follow",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[_follow_limit],
)
async def unfollow_user(username: str, user: CurrentUser, session: SessionDep):
    await service.unfollow(session, user.id, username)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@follows_router.get("/follow-requests", response_model=list[PersonOut])
async def list_follow_requests(user: CurrentUser, session: SessionDep):
    return await service.pending_requests(session, user.id)


@follows_router.post(
    "/follow-requests/{user_id}/accept",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[_follow_limit],
)
async def accept_follow_request(user_id: UUID, user: CurrentUser, session: SessionDep):
    await service.answer_request(session, user.id, user_id, accept=True)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@follows_router.post(
    "/follow-requests/{user_id}/reject",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[_follow_limit],
)
async def reject_follow_request(user_id: UUID, user: CurrentUser, session: SessionDep):
    await service.answer_request(session, user.id, user_id, accept=False)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


CursorParam = Annotated[str | None, Query(max_length=200)]


@follows_router.get("/profiles/{username}/followers", response_model=PersonPage)
async def list_followers(
    username: str, user: CurrentUser, session: SessionDep, cursor: CursorParam = None
):
    people, next_cursor = await service.list_connections(
        session, user, username, direction="followers", cursor=cursor
    )
    return {"items": people, "next_cursor": next_cursor}


@follows_router.get("/profiles/{username}/following", response_model=PersonPage)
async def list_following(
    username: str, user: CurrentUser, session: SessionDep, cursor: CursorParam = None
):
    people, next_cursor = await service.list_connections(
        session, user, username, direction="following", cursor=cursor
    )
    return {"items": people, "next_cursor": next_cursor}


@profiles_router.get(
    "/{username}",
    response_model=PublicProfile,
    dependencies=[Depends(user_rate_limit("profile_lookup", 60, 60))],
)
async def get_public_profile(username: str, user: CurrentUser, session: SessionDep):
    return await service.public_profile(session, user, username)


router.include_router(blocks_router)
router.include_router(follows_router)
router.include_router(profiles_router)
