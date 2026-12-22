from datetime import date
from uuid import UUID

from sqlalchemy import Select, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.selectable import Subquery

from estudos.modules.exams.models import Exam


def next_exams_subquery(user_id: UUID, today: date) -> Subquery:
    """Uma linha por materia: a proxima prova do usuario (data >= hoje local)."""
    return (
        select(Exam.subject_id, Exam.exam_date, Exam.title)
        .where(Exam.user_id == user_id, Exam.exam_date >= today)
        .ext(distinct_on(Exam.subject_id))
        .order_by(Exam.subject_id, Exam.exam_date, Exam.created_at)
        .subquery()
    )


def next_exam_query(user_id: UUID, subject_id: UUID, today: date) -> Select:
    return (
        select(Exam.exam_date, Exam.title)
        .where(Exam.user_id == user_id, Exam.subject_id == subject_id, Exam.exam_date >= today)
        .order_by(Exam.exam_date, Exam.created_at)
        .limit(1)
    )


async def next_exam(
    session: AsyncSession, user_id: UUID, subject_id: UUID, today: date
) -> tuple[date, str] | None:
    row = (await session.execute(next_exam_query(user_id, subject_id, today))).first()
    return (row[0], row[1]) if row else None
