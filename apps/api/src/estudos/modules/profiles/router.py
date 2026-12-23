from uuid import UUID

from fastapi import APIRouter, HTTPException, Response, status
from sqlalchemy import select

from estudos.core.deps import CurrentUser, SessionDep
from estudos.modules.profiles import service
from estudos.modules.profiles.models import Block
from estudos.modules.profiles.schemas import BlockedUser
from estudos.modules.users.models import User

router = APIRouter(prefix="/blocks", tags=["blocks"])


@router.get("", response_model=list[BlockedUser])
async def list_blocks(user: CurrentUser, session: SessionDep):
    # So os bloqueios que EU fiz: nunca revela quem me bloqueou.
    rows = await session.scalars(
        select(User)
        .join(Block, Block.blocked_id == User.id)
        .where(Block.blocker_id == user.id)
        .order_by(Block.created_at.desc(), User.id)
    )
    return list(rows)


@router.put("/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def block_user(user_id: UUID, user: CurrentUser, session: SessionDep):
    if user_id == user.id:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "Voce nao pode bloquear a si mesmo"
        )
    if await session.get(User, user_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Usuario nao encontrado")
    await service.block(session, user.id, user_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def unblock_user(user_id: UUID, user: CurrentUser, session: SessionDep):
    await service.unblock(session, user.id, user_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
