from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.modules.subjects.models import Subject, Topic
from estudos.modules.users.models import User


def visible_subjects(user: User):
    """Catalogo compartilhado + disciplinas do proprio usuario."""
    return or_(Subject.owner_id.is_(None), Subject.owner_id == user.id)


async def get_visible_subject(session: AsyncSession, user: User, subject_id: UUID) -> Subject:
    subject = await session.scalar(
        select(Subject).where(Subject.id == subject_id, visible_subjects(user))
    )
    if subject is None:
        # 404 tambem para disciplina de outro usuario: nao revela que existe.
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Disciplina nao encontrada")
    return subject


async def get_visible_topic(session: AsyncSession, user: User, topic_id: UUID) -> Topic:
    topic = await session.scalar(
        select(Topic).join(Subject).where(Topic.id == topic_id, visible_subjects(user))
    )
    if topic is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Assunto nao encontrado")
    return topic
