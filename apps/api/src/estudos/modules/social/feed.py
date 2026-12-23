"""Feed (Fase 4): aba "Seguindo" (cursor) e aba "Para voce" (pontuacao em Python).

Os dois feeds sao consultas sobre `visible_posts(viewer)`, a unica porta de leitura de posts:
bloqueio, post oculto ou apagado, perfil privado e a regra de participacao ja estao nela. O
resultado vira `PostOut` por `build_post_outs`, UMA chamada por pagina.
"""

from datetime import timedelta

from sqlalchemy import and_, exists, or_, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.pagination import decode_cursor, encode_cursor
from estudos.modules.profiles.models import Follow
from estudos.modules.profiles.policy import can_participate
from estudos.modules.social import ranking
from estudos.modules.social.models import Comment, Post, PostSupport
from estudos.modules.social.schemas import FeedPage
from estudos.modules.social.service import PAGE_SIZE, build_post_outs, post_counter
from estudos.modules.social.visibility import visible_posts
from estudos.modules.subjects.models import Enrollment
from estudos.modules.users import clock
from estudos.modules.users.models import User

FOR_YOU_WINDOW = timedelta(days=14)
FOR_YOU_CANDIDATES = 200
FOR_YOU_LAST_PAGE = 4  # 5 paginas de 20 = no maximo 100 posts por consulta


def _followed_by(viewer: User):
    """Autores que `viewer` segue com seguimento aceito (subconsulta correlacionada ao post)."""
    return (
        select(Follow.follower_id)
        .where(
            Follow.follower_id == viewer.id,
            Follow.followee_id == Post.author_id,
            Follow.status == "accepted",
        )
        .correlate(Post)
        .exists()
    )


async def following_feed(session: AsyncSession, viewer: User, cursor: str | None) -> FeedPage:
    """Posts dos seguidos (aceitos) e os proprios, mais novos primeiro, 20 por pagina."""
    # Quem nao participa da rede (menor restrito, sem username) nao tem "seguindo": so os
    # proprios posts, mesmo que sobre um seguimento antigo (a idade pode ter mudado).
    authors = Post.author_id == viewer.id
    if can_participate(viewer.birth_date, viewer.username):
        authors = or_(authors, _followed_by(viewer))
    query = select(Post).where(authors, visible_posts(viewer))
    if cursor is not None:
        before_at, before_id = decode_cursor(cursor)
        query = query.where(tuple_(Post.created_at, Post.id) < tuple_(before_at, before_id))
    query = query.order_by(Post.created_at.desc(), Post.id.desc()).limit(PAGE_SIZE + 1)
    posts = list(await session.scalars(query))
    page = posts[:PAGE_SIZE]
    next_cursor = None
    if len(posts) > PAGE_SIZE:
        next_cursor = encode_cursor(page[-1].created_at, page[-1].id)
    return FeedPage(items=await build_post_outs(session, viewer, page), next_cursor=next_cursor)


async def for_you_feed(session: AsyncSession, viewer: User, page: int) -> FeedPage:
    """Os 200 posts visiveis mais recentes dos ultimos 14 dias, pontuados e paginados."""
    if page > FOR_YOU_LAST_PAGE:
        return FeedPage(items=[])
    now = clock.utcnow()
    enrolled = exists().where(
        Enrollment.user_id == viewer.id, Enrollment.subject_id == Post.subject_id
    )
    rows = (
        await session.execute(
            select(
                Post,
                enrolled.correlate(Post).label("subject_match"),
                _followed_by(viewer).label("author_followed"),
                post_counter(PostSupport).label("supports"),
                # Mesmos contadores do `PostOut`: comentario apagado ou oculto nao conta.
                post_counter(
                    Comment, Comment.deleted_at.is_(None), Comment.hidden_at.is_(None)
                ).label("comments"),
            )
            .where(
                and_(
                    Post.author_id != viewer.id,
                    Post.created_at >= now - FOR_YOU_WINDOW,
                    visible_posts(viewer),
                )
            )
            .order_by(Post.created_at.desc(), Post.id.desc())
            .limit(FOR_YOU_CANDIDATES)
        )
    ).all()
    posts = {row.Post.id: row.Post for row in rows}
    ranked = ranking.rank(
        ranking.FeedCandidate(
            id=row.Post.id,
            created_at=row.Post.created_at,
            age_hours=(now - row.Post.created_at).total_seconds() / 3600,
            subject_match=row.subject_match,
            author_followed=row.author_followed,
            supports=row.supports,
            comments=row.comments,
        )
        for row in rows
    )
    start = page * PAGE_SIZE
    chosen = ranked[start : start + PAGE_SIZE]
    has_more = len(ranked) > start + PAGE_SIZE and page < FOR_YOU_LAST_PAGE
    return FeedPage(
        items=await build_post_outs(session, viewer, [posts[c.id] for c in chosen]),
        next_page=page + 1 if has_more else None,
    )
