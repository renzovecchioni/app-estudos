from uuid import UUID

from fastapi import APIRouter, Depends, Response, status

from estudos.core.deps import CurrentUser, SessionDep
from estudos.core.ratelimit import rate_limit
from estudos.modules.social import service
from estudos.modules.social.schemas import PostCreated, PostIn

router = APIRouter(prefix="/posts", tags=["posts"])


@router.post(
    "",
    response_model=PostCreated,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(rate_limit("post", 6, 60))],
)
async def create_post(body: PostIn, user: CurrentUser, session: SessionDep):
    return await service.create_post(session, user, body)


@router.delete("/{post_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_post(post_id: UUID, user: CurrentUser, session: SessionDep):
    await service.delete_post(session, user, post_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
