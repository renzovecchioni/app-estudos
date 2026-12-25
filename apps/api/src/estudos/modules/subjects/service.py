from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.text import normalize_search
from estudos.modules.subjects.models import Subject, Topic
from estudos.modules.users.models import User


def visible_subjects(user: User):
    """Catalogo compartilhado + disciplinas do proprio usuario."""
    return or_(Subject.owner_id.is_(None), Subject.owner_id == user.id)


def subject_not_found() -> HTTPException:
    """404 tambem para disciplina de outro usuario: nao revela que existe."""
    return HTTPException(status.HTTP_404_NOT_FOUND, "Disciplina nao encontrada")


async def get_visible_subject(session: AsyncSession, user: User, subject_id: UUID) -> Subject:
    subject = await session.scalar(
        select(Subject).where(Subject.id == subject_id, visible_subjects(user))
    )
    if subject is None:
        raise subject_not_found()
    return subject


async def get_visible_topic(session: AsyncSession, user: User, topic_id: UUID) -> Topic:
    topic = await session.scalar(
        select(Topic).join(Subject).where(Topic.id == topic_id, visible_subjects(user))
    )
    if topic is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Assunto nao encontrado")
    return topic


async def search_subjects(
    session: AsyncSession, user: User, q: str | None
) -> list[tuple[Subject, int, list[str]]]:
    """Materias visiveis cujo nome ou algum assunto contem `q`. Sem `q`, todas.

    Filtra em Python: o catalogo e pequeno. `unaccent`/`pg_trgm` entram com a busca geral
    da Rede (Fase 4).
    """
    subjects = list(
        await session.scalars(select(Subject).where(visible_subjects(user)).order_by(Subject.name))
    )
    topics_by_subject: dict[UUID, list[str]] = {s.id: [] for s in subjects}
    rows = await session.execute(
        select(Topic.subject_id, Topic.name)
        .where(Topic.subject_id.in_(topics_by_subject))
        .order_by(Topic.name)
    )
    for subject_id, name in rows:
        topics_by_subject[subject_id].append(name)

    needle = normalize_search(q) if q else ""
    result: list[tuple[Subject, int, list[str]]] = []
    for subject in subjects:
        topics = topics_by_subject[subject.id]
        if not needle:
            result.append((subject, len(topics), []))
        elif needle in normalize_search(subject.name):
            result.append((subject, len(topics), []))
        else:
            matched = [t for t in topics if needle in normalize_search(t)][:5]
            if matched:
                result.append((subject, len(topics), matched))
    return result
