"""Feed (Fase 4): aba "Seguindo" (cursor) e aba "Para voce" (pontuacao em Python).

Os dois feeds sao consultas sobre `visible_posts(viewer)`, a unica porta de leitura de posts:
bloqueio, post oculto ou apagado, perfil privado e a regra de participacao ja estao nela. O
resultado vira `PostOut` por `build_post_outs`, UMA chamada por pagina.
"""

from datetime import timedelta

from sqlalchemy import Select, and_, any_, exists, func, or_, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.pagination import decode_cursor, encode_cursor
from estudos.modules.communities.models import Community
from estudos.modules.communities.visibility import membership_is, visible_communities
from estudos.modules.profiles.models import Follow
from estudos.modules.profiles.policy import can_participate
from estudos.modules.social import ranking
from estudos.modules.social.models import Comment, Post, PostSupport
from estudos.modules.social.schemas import FeedPage
from estudos.modules.social.service import PAGE_SIZE, build_post_outs, post_counter
from estudos.modules.social.visibility import author_banned_from_community, visible_posts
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


def _in_my_communities(viewer: User):
    """Posts com o rotulo de uma comunidade publica de que `viewer` e membro ativo, menos os de
    autor banido dela.

    So escolhe posts; quem pode le-los continua decidido por `visible_posts`. Os dois predicados
    de comunidade juntos negam a apagada e o vinculo antigo de um menor restrito.
    """
    labelled = (
        select(Community.id)
        .where(
            Community.id == Post.community_id,
            Community.visibility == "public",
            visible_communities(viewer),
            membership_is(viewer, "active"),
        )
        .correlate(Post)
        .exists()
    )
    return and_(labelled, ~author_banned_from_community())


def _any_of(query: Select):
    """`ANY(ARRAY(query))`: a subconsulta roda uma vez e o resultado serve de chave de indice."""
    return any_(func.array(query.scalar_subquery()))


async def following_feed(session: AsyncSession, viewer: User, cursor: str | None) -> FeedPage:
    """Posts dos seguidos (aceitos), das comunidades publicas de que `viewer` e membro ativo e os
    proprios, mais novos primeiro, 20 por pagina."""
    # Seguimento so vale para quem participa da rede: em menor restrito ou sem username, um
    # vinculo antigo pode ter sobrado (a idade pode ter mudado). As comunidades tem a propria
    # regra: o adulto que perdeu o username continua membro, entao segue vendo os posts delas.
    # As duas listas viram vetores (`= ANY(ARRAY(...))`) para o Postgres combinar os indices por
    # autor e por comunidade. Com `EXISTS` dentro do `OR` ele percorria os posts um a um ate
    # juntar uma pagina: todos, para quem segue pouca gente.
    mine = select(Community.id).where(
        Community.visibility == "public",
        visible_communities(viewer),
        membership_is(viewer, "active"),
    )
    chosen = or_(
        Post.author_id == viewer.id,
        and_(Post.community_id == _any_of(mine), ~author_banned_from_community()),
    )
    if can_participate(viewer.birth_date, viewer.username):
        followed = select(Follow.followee_id).where(
            Follow.follower_id == viewer.id, Follow.status == "accepted"
        )
        chosen = or_(chosen, Post.author_id == _any_of(followed))
    query = select(Post).where(chosen, visible_posts(viewer))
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
                _in_my_communities(viewer).label("community_member"),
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
            community_member=row.community_member,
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
