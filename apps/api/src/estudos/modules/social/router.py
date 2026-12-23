from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response, status

from estudos.core.deps import CurrentUser, SessionDep
from estudos.core.ratelimit import rate_limit
from estudos.modules.profiles.service import visible_profile
from estudos.modules.social import feed, service
from estudos.modules.social.schemas import FeedPage, PostIn, PostOut, PostPage

router = APIRouter()
posts_router = APIRouter(prefix="/posts", tags=["posts"])
profile_posts_router = APIRouter(prefix="/profiles", tags=["posts"])
feed_router = APIRouter(prefix="/feed", tags=["feed"])


@posts_router.post(
    "",
    response_model=PostOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(rate_limit("post", 6, 60))],
)
async def create_post(body: PostIn, user: CurrentUser, session: SessionDep):
    post = await service.create_post(session, user, body)
    return (await service.build_post_outs(session, user, [post]))[0]


@posts_router.get("/{post_id}", response_model=PostOut)
async def get_post(post_id: UUID, user: CurrentUser, session: SessionDep):
    return await service.read_post(session, user, post_id)


@posts_router.delete("/{post_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_post(post_id: UUID, user: CurrentUser, session: SessionDep):
    await service.delete_post(session, user, post_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@profile_posts_router.get("/{username}/posts", response_model=PostPage)
async def list_profile_posts(
    username: str,
    user: CurrentUser,
    session: SessionDep,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
):
    author = await visible_profile(session, user, username)  # 404 se o perfil nao e visivel
    items, next_cursor = await service.profile_posts(session, user, author, cursor)
    return {"items": items, "next_cursor": next_cursor}


@feed_router.get("", response_model=FeedPage)
async def get_feed(
    user: CurrentUser,
    session: SessionDep,
    tab: Literal["following", "for_you"],
    cursor: Annotated[str | None, Query(max_length=200)] = None,
    page: Annotated[int, Query(ge=0)] = 0,
):
    """`following` pagina por `cursor` (ignora `page`); `for_you` por `page` (ignora `cursor`)."""
    if tab == "following":
        return await feed.following_feed(session, user, cursor)
    return await feed.for_you_feed(session, user, page)


router.include_router(posts_router)
router.include_router(profile_posts_router)
router.include_router(feed_router)
