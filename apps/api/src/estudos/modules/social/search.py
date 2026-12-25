"""Busca da Rede: usuarios, posts, materias, assuntos, questoes e comunidades.

Regra de ouro: o filtro de visibilidade entra na MESMA consulta que filtra pelo termo e antes
do `LIMIT`. Item invisivel nunca ocupa vaga, nunca muda a ordem e nunca gera erro diferente
(sem oraculo de existencia). A visibilidade vem das portas unicas: `visible_posts` (posts),
`visible_subjects` (materias, assuntos e questoes) e `blocked_ids` + `participant_filter`
(usuarios); nada e reimplementado aqui. Comunidades: so as publicas e nao apagadas
(`listed_communities`) que quem busca pode ver (`visible_communities`: o banido nao), e so para
quem participa da rede (`can_participate`), como em descobrir.

O termo chega normalizado de `normalize_search` (Python); `users.search_text` e
`posts.search_text` foram gravados com a mesma funcao. Materias, assuntos, questoes e comunidades
comparam `unaccent(lower(campo))` no SQL.
Limite conhecido: letras que o Python e o `unaccent` do Postgres tratam diferente (ß, ø, ł, đ,
æ) podem nao casar entre si nessas buscas; fica para quando houver coluna normalizada.
"""

import re

from sqlalchemy import ColumnElement, Select, case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.text import LIKE_ESCAPE, escape_like, normalize_search
from estudos.modules.communities.models import Community
from estudos.modules.communities.visibility import (
    active_member_count,
    listed_communities,
    visible_communities,
)
from estudos.modules.profiles.policy import can_participate
from estudos.modules.profiles.service import blocked_ids, participant_filter
from estudos.modules.questions.models import Question
from estudos.modules.social.models import Post
from estudos.modules.social.schemas import (
    CommunityHit,
    PostOut,
    QuestionHit,
    SearchOut,
    SubjectHit,
    TopicHit,
    UserHit,
)
from estudos.modules.social.service import build_post_outs
from estudos.modules.social.visibility import visible_posts
from estudos.modules.subjects.models import Subject, Topic
from estudos.modules.subjects.service import visible_subjects
from estudos.modules.users.models import User

MIN_QUERY = 2
MAX_QUERY = 80
PER_TYPE = 10
EXCERPT_MAX = 160
_BLANKS = re.compile(r"\s+")


def clean_query(raw: str) -> str | None:
    """Termo normalizado (sem acento, minusculo, espacos colapsados) ou `None` se invalido.

    Valido: 2 a 80 caracteres depois do `strip` e da normalizacao, sem NUL (o Postgres recusa).
    """
    if "\x00" in raw:
        return None
    term = _BLANKS.sub(" ", normalize_search(raw)).strip()
    return term if MIN_QUERY <= len(term) <= MAX_QUERY else None


def _folded(column: ColumnElement[str]) -> ColumnElement[str]:
    return func.unaccent(func.lower(column))


def _contains(column: ColumnElement[str], term: str) -> ColumnElement[bool]:
    return column.like(f"%{escape_like(term)}%", escape=LIKE_ESCAPE)


def _starts_with(column: ColumnElement[str], term: str) -> ColumnElement[bool]:
    return column.like(f"{escape_like(term)}%", escape=LIKE_ESCAPE)


def _prefix_first(column: ColumnElement[str], term: str):
    """Chave de ordenacao: 0 quando o campo comeca com o termo, 1 nos demais."""
    return case((_starts_with(column, term), 0), else_=1)


async def search_users(session: AsyncSession, viewer: User, term: str) -> list[UserHit]:
    """Adultos com `username`, perfil publico ou so para seguidores, sem bloqueio e nunca o
    proprio. Quem busca pode ser menor restrito: a exposicao e decidida pelo ALVO."""
    query = (
        select(User)
        .where(
            participant_filter(),
            User.profile_visibility.in_(("public", "followers")),
            User.id != viewer.id,
            User.id.not_in(await blocked_ids(session, viewer.id)),
            User.search_text.ilike(f"%{escape_like(term)}%", escape=LIKE_ESCAPE),
        )
        .order_by(
            _prefix_first(User.username, term),
            func.lower(func.coalesce(User.display_name, User.username)),
            User.username,
        )
        .limit(PER_TYPE)
    )
    return [
        UserHit(username=u.username, display_name=u.display_name, avatar_file_id=u.avatar_file_id)
        for u in await session.scalars(query)
    ]


async def search_posts(session: AsyncSession, viewer: User, term: str) -> list[PostOut]:
    query = (
        select(Post)
        .where(
            Post.search_text.ilike(f"%{escape_like(term)}%", escape=LIKE_ESCAPE),
            visible_posts(viewer),
        )
        .order_by(Post.created_at.desc(), Post.id.desc())
        .limit(PER_TYPE)
    )
    return await build_post_outs(session, viewer, list(await session.scalars(query)))


def _by_name(query: Select, column: ColumnElement[str], term: str, id_column) -> Select:
    folded = _folded(column)
    return query.order_by(_prefix_first(folded, term), folded, id_column).limit(PER_TYPE)


async def search_subjects(session: AsyncSession, viewer: User, term: str) -> list[SubjectHit]:
    query = select(Subject.id, Subject.name).where(
        visible_subjects(viewer), _contains(_folded(Subject.name), term)
    )
    rows = await session.execute(_by_name(query, Subject.name, term, Subject.id))
    return [SubjectHit(id=i, name=n) for i, n in rows]


async def search_topics(session: AsyncSession, viewer: User, term: str) -> list[TopicHit]:
    query = (
        select(Topic.id, Topic.name, Subject.id, Subject.name)
        .join(Subject, Subject.id == Topic.subject_id)
        .where(visible_subjects(viewer), _contains(_folded(Topic.name), term))
    )
    rows = await session.execute(_by_name(query, Topic.name, term, Topic.id))
    return [
        TopicHit(id=i, name=n, subject_id=s_id, subject_name=s_name) for i, n, s_id, s_name in rows
    ]


def _excerpt(statement: str) -> str:
    """Enunciado em uma linha, com no maximo 160 caracteres (reticencias contam)."""
    line = _BLANKS.sub(" ", statement).strip()
    return line if len(line) <= EXCERPT_MAX else line[: EXCERPT_MAX - 1].rstrip() + "…"


async def search_questions(session: AsyncSession, viewer: User, term: str) -> list[QuestionHit]:
    """So o enunciado e comparado; alternativas, gabarito e solucoes nunca saem daqui."""
    query = (
        select(Question.id, Question.topic_id, Question.statement, Subject.name)
        .join(Topic, Topic.id == Question.topic_id)
        .join(Subject, Subject.id == Topic.subject_id)
        .where(visible_subjects(viewer), _contains(_folded(Question.statement), term))
    )
    rows = await session.execute(_by_name(query, Question.statement, term, Question.id))
    return [
        QuestionHit(
            id=i, topic_id=t, statement_excerpt=_excerpt(statement), subject_name=subject_name
        )
        for i, t, statement, subject_name in rows
    ]


async def search_communities(session: AsyncSession, viewer: User, term: str) -> list[CommunityHit]:
    """So pelo nome. Vazia para quem nao participa da rede, como `communities.service.discover`:
    o menor restrito nunca descobre uma comunidade publica, e o banido nao ve a que o baniu."""
    if not can_participate(viewer.birth_date, viewer.username):
        return []
    query = select(
        Community.id, Community.name, Community.category, active_member_count().label("members")
    ).where(
        listed_communities(),
        visible_communities(viewer),
        _contains(_folded(Community.name), term),
    )
    rows = await session.execute(_by_name(query, Community.name, term, Community.id))
    return [CommunityHit(id=i, name=n, category=c, member_count=m) for i, n, c, m in rows]


async def search(session: AsyncSession, viewer: User, term: str, kind: str = "all") -> SearchOut:
    """Ate 10 itens por tipo pedido; os outros tipos voltam como lista vazia.

    Comunidades so quando pedidas (`communities`): `all` continua com os tipos da Fase 4.
    """
    out = SearchOut(users=[], posts=[], subjects=[], topics=[], questions=[])
    if kind in ("all", "users"):
        out.users = await search_users(session, viewer, term)
    if kind in ("all", "posts"):
        out.posts = await search_posts(session, viewer, term)
    if kind in ("all", "subjects"):
        out.subjects = await search_subjects(session, viewer, term)
    if kind in ("all", "topics"):
        out.topics = await search_topics(session, viewer, term)
    if kind in ("all", "questions"):
        out.questions = await search_questions(session, viewer, term)
    if kind == "communities":
        out.communities = await search_communities(session, viewer, term)
    return out
