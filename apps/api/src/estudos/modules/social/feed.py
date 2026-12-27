"""Feed (Fase 4): aba "Seguindo" (cursor) e aba "Para voce" (pontuacao em Python).

Os dois feeds sao consultas sobre `visible_posts(viewer)`, a unica porta de leitura de posts:
bloqueio, post oculto ou apagado, perfil privado e a regra de participacao ja estao nela. O
resultado vira `PostOut` por `build_post_outs`, UMA chamada por pagina.
"""

from datetime import timedelta

from sqlalchemy import (
    ColumnElement,
    Select,
    Uuid,
    and_,
    exists,
    literal,
    or_,
    select,
    text,
    true,
    tuple_,
    union,
    union_all,
)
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

NEWEST_FIRST = (Post.created_at.desc(), Post.id.desc())
# Posts mais novos do app que o "Seguindo" percorre antes de buscar fonte a fonte.
FOLLOWING_WINDOW = 2_000
FOR_YOU_WINDOW = timedelta(days=14)
FOR_YOU_CANDIDATES = 200
FOR_YOU_LAST_PAGE = 4  # 5 paginas de 20 = no maximo 100 posts por consulta


def _follows_of(viewer: User) -> tuple[ColumnElement[bool], ...]:
    """Condicoes de "`viewer` segue" (seguimento aceito), usadas pelas duas abas."""
    return (Follow.follower_id == viewer.id, Follow.status == "accepted")


def _my_public_communities(viewer: User) -> tuple[ColumnElement[bool], ...]:
    """Condicoes sobre `Community`: publica de que `viewer` e membro ativo, usadas pelas duas abas.

    Os dois predicados de comunidade juntos negam a apagada e o vinculo antigo de um menor
    restrito.
    """
    return (
        Community.visibility == "public",
        visible_communities(viewer),
        membership_is(viewer, "active"),
    )


def _followed_by(viewer: User):
    """Autores que `viewer` segue com seguimento aceito (subconsulta correlacionada ao post)."""
    return (
        select(Follow.follower_id)
        .where(*_follows_of(viewer), Follow.followee_id == Post.author_id)
        .correlate(Post)
        .exists()
    )


def _in_my_communities(viewer: User):
    """Posts com o rotulo de uma comunidade publica de que `viewer` e membro ativo, menos os de
    autor banido dela.

    So escolhe posts; quem pode le-los continua decidido por `visible_posts`.
    """
    labelled = (
        select(Community.id)
        .where(Community.id == Post.community_id, *_my_public_communities(viewer))
        .correlate(Post)
        .exists()
    )
    return and_(labelled, ~author_banned_from_community())


def _following_by_source(viewer: User, before: tuple, limit: int) -> Select:
    """Os `limit` posts mais novos buscados fonte a fonte: os `limit` mais novos de cada autor e
    de cada comunidade (um indice por fonte), depois juntados.

    O custo cresce com o numero de fontes, nao com o de posts delas.
    """

    def newest(sources, column, *extra):
        each = (
            select(Post.id, Post.created_at)
            .where(column == sources.c.source, visible_posts(viewer), *extra, *before)
            .order_by(*NEWEST_FIRST)
            .limit(limit)
            .correlate(sources)
            .lateral()
        )
        return select(each.c.id, each.c.created_at).select_from(sources).join(each, true())

    authors = select(literal(viewer.id, Uuid).label("source"))
    if can_participate(viewer.birth_date, viewer.username):
        followed = select(Follow.followee_id).where(*_follows_of(viewer))
        authors = union_all(authors, followed)
    mine = select(Community.id.label("source")).where(*_my_public_communities(viewer))
    found = union(  # sem `ALL`: o post de um seguido numa comunidade minha vem pelos dois lados
        newest(authors.subquery(), Post.author_id),
        newest(mine.subquery(), Post.community_id, ~author_banned_from_community()),
    ).subquery()
    top = select(found.c.id).order_by(found.c.created_at.desc(), found.c.id.desc()).limit(limit)
    return select(Post).where(Post.id.in_(top)).order_by(*NEWEST_FIRST)


async def _following_posts(
    session: AsyncSession, viewer: User, before: tuple, limit: int
) -> list[Post]:
    """Ate `limit` posts da aba "Seguindo", em um de dois planos com o mesmo resultado.

    1) Percorre em ordem os `FOLLOWING_WINDOW` posts mais novos do app: enche a pagina cedo para
    quem segue muita coisa ativa. 2) Se nao encheu, busca fonte a fonte: barato para quem segue
    pouco ou so fontes paradas, casos em que percorrer os posts leria o banco inteiro.
    """
    floor = (
        await session.execute(
            select(Post.created_at, Post.id)
            .where(*before)
            .order_by(*NEWEST_FIRST)
            .offset(FOLLOWING_WINDOW - 1)
            .limit(1)
        )
    ).first()
    # Seguimento so vale para quem participa da rede: em menor restrito ou sem username, um
    # vinculo antigo pode ter sobrado (a idade pode ter mudado). As comunidades tem a propria
    # regra: o adulto que perdeu o username continua membro, entao segue vendo os posts delas.
    chosen = or_(Post.author_id == viewer.id, _in_my_communities(viewer))
    if can_participate(viewer.birth_date, viewer.username):
        chosen = or_(chosen, _followed_by(viewer))
    query = select(Post).where(chosen, visible_posts(viewer), *before)
    if floor is not None:
        query = query.where(tuple_(Post.created_at, Post.id) >= tuple_(*floor))
    posts = list(await session.scalars(query.order_by(*NEWEST_FIRST).limit(limit)))
    if floor is None or len(posts) == limit:  # sem piso, a janela ja era o banco inteiro
        return posts
    # O custo estimado (um `LIMIT` por fonte) passa o limiar do JIT, que com milhares de fontes
    # levaria varias vezes o tempo da propria consulta para compilar. Vale ate o fim da transacao.
    await session.execute(text("SET LOCAL jit = off"))
    return list(await session.scalars(_following_by_source(viewer, before, limit)))


async def following_feed(session: AsyncSession, viewer: User, cursor: str | None) -> FeedPage:
    """Posts dos seguidos (aceitos), das comunidades publicas de que `viewer` e membro ativo e os
    proprios, mais novos primeiro, 20 por pagina."""
    before = ()
    if cursor is not None:
        before_at, before_id = decode_cursor(cursor)
        before = (tuple_(Post.created_at, Post.id) < tuple_(before_at, before_id),)
    posts = await _following_posts(session, viewer, before, PAGE_SIZE + 1)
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
