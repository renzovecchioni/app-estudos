from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status

from estudos.core.deps import CurrentUser, SessionDep
from estudos.core.ratelimit import rate_limit, user_rate_limit
from estudos.core.storage import get_storage
from estudos.modules.materials.schemas import MaterialOut
from estudos.modules.profiles.service import visible_profile
from estudos.modules.social import comments, feed, library, service
from estudos.modules.social import search as search_service
from estudos.modules.social.schemas import (
    AnswerIn,
    AnswerOut,
    CommentIn,
    CommentOut,
    CommentPage,
    FeedPage,
    MarkIn,
    PostIn,
    PostOut,
    PostPage,
    SaveToSubjectIn,
    SearchOut,
)

SearchType = Literal["all", "users", "posts", "subjects", "topics", "questions", "communities"]

router = APIRouter()
posts_router = APIRouter(prefix="/posts", tags=["posts"])
profile_posts_router = APIRouter(prefix="/profiles", tags=["posts"])
feed_router = APIRouter(prefix="/feed", tags=["feed"])
saved_router = APIRouter(prefix="/saved-posts", tags=["posts"])
comments_router = APIRouter(prefix="/comments", tags=["comments"])
search_router = APIRouter(prefix="/search", tags=["search"])

# Um balde so para o marcador "Salvos" e o salvar na materia (post e mensagem de canal): cada
# `rate_limit(...)` cria um limitador proprio, entao a dependencia e criada uma vez e reutilizada
# aqui e em `communities/router.py`.
save_post_limit = Depends(rate_limit("save_post", 30, 60))


@posts_router.post(
    "",
    response_model=PostOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(rate_limit("post", 6, 60))],
)
async def create_post(body: PostIn, user: CurrentUser, session: SessionDep):
    post = await service.create_post(session, user, body)
    return await service.build_post_out(session, user, post)


@posts_router.get("/{post_id}", response_model=PostOut)
async def get_post(post_id: UUID, user: CurrentUser, session: SessionDep):
    return await service.read_post(session, user, post_id)


@posts_router.delete("/{post_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_post(post_id: UUID, user: CurrentUser, session: SessionDep):
    await service.delete_post(session, user, post_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@posts_router.put("/{post_id}/support", status_code=status.HTTP_204_NO_CONTENT)
async def support_post(post_id: UUID, user: CurrentUser, session: SessionDep):
    await service.support_post(session, user, post_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@posts_router.delete("/{post_id}/support", status_code=status.HTTP_204_NO_CONTENT)
async def unsupport_post(post_id: UUID, user: CurrentUser, session: SessionDep):
    await service.unsupport_post(session, user, post_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@posts_router.put(
    "/{post_id}/saved",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[save_post_limit],
)
async def save_post(post_id: UUID, user: CurrentUser, session: SessionDep):
    await service.save_post(session, user, post_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@posts_router.delete("/{post_id}/saved", status_code=status.HTTP_204_NO_CONTENT)
async def unsave_post(post_id: UUID, user: CurrentUser, session: SessionDep):
    await service.unsave_post(session, user, post_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@posts_router.post(
    "/{post_id}/save-to-subject",
    response_model=list[MaterialOut],
    status_code=status.HTTP_201_CREATED,
    dependencies=[save_post_limit],
)
async def save_post_to_subject(
    post_id: UUID, body: SaveToSubjectIn, user: CurrentUser, session: SessionDep
):
    """Copia o post para a biblioteca da materia: um material por anexo, ou uma nota."""
    return await library.save_to_subject(session, get_storage(), user, post_id, body.subject_id)


@posts_router.post(
    "/{post_id}/answer",
    response_model=AnswerOut,
    dependencies=[Depends(rate_limit("answer", 60, 60))],
)
async def answer_post(post_id: UUID, body: AnswerIn, user: CurrentUser, session: SessionDep):
    """Unica rota (fora o detalhe do post) que revela o gabarito, e so a quem respondeu."""
    return await service.answer_question(session, user, post_id, body.choice_index)


@posts_router.get("/{post_id}/comments", response_model=CommentPage)
async def list_post_comments(
    post_id: UUID,
    user: CurrentUser,
    session: SessionDep,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
):
    """Comentarios de topo, do mais antigo ao mais novo, cada um com as respostas."""
    return await comments.list_comments(session, user, post_id, cursor)


@posts_router.post(
    "/{post_id}/comments",
    response_model=CommentOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(rate_limit("comment", 20, 60))],
)
async def create_post_comment(
    post_id: UUID, body: CommentIn, user: CurrentUser, session: SessionDep
):
    return await comments.create_comment(session, user, post_id, body)


@comments_router.delete("/{comment_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_comment(comment_id: UUID, user: CurrentUser, session: SessionDep):
    await comments.delete_comment(session, user, comment_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@comments_router.put("/{comment_id}/mark", response_model=CommentOut)
async def mark_comment(comment_id: UUID, body: MarkIn, user: CurrentUser, session: SessionDep):
    """Duvida: so o autor do post marca `helpful` (varias) ou `accepted` (uma por post)."""
    return await comments.mark_comment(session, user, comment_id, body.mark)


@saved_router.get("", response_model=FeedPage)
async def list_saved_posts(
    user: CurrentUser,
    session: SessionDep,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
):
    return await service.saved_posts(session, user, cursor)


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


@feed_router.get(
    "", response_model=FeedPage, dependencies=[Depends(user_rate_limit("feed", 60, 60))]
)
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


@search_router.get(
    "", response_model=SearchOut, dependencies=[Depends(rate_limit("search", 30, 60))]
)
async def search(
    user: CurrentUser,
    session: SessionDep,
    q: Annotated[str, Query(max_length=500)],
    kind: Annotated[SearchType, Query(alias="type")] = "all",
):
    """Usuarios, posts, materias, assuntos e questoes que o usuario ja pode ver (10 por tipo).

    `type=communities` traz so comunidades publicas (nada para quem nao participa da rede);
    `all` nao as inclui."""
    term = search_service.clean_query(q)
    if term is None:  # a forma do pedido e validada antes de qualquer consulta
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "A busca precisa de 2 a 80 caracteres"
        )
    return await search_service.search(session, user, term, kind)


router.include_router(posts_router)
router.include_router(profile_posts_router)
router.include_router(feed_router)
router.include_router(saved_router)
router.include_router(comments_router)
router.include_router(search_router)
