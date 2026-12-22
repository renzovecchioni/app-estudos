from datetime import UTC, datetime
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.modules.attempts.models import Attempt
from estudos.modules.exams.service import next_exam, next_exams_subquery
from estudos.modules.mistakes.models import Mistake
from estudos.modules.questions.models import Question
from estudos.modules.reviews.models import Review
from estudos.modules.subjects.models import Enrollment, Topic
from estudos.modules.today.allocation import MINUTES_PER_ITEM, allocate_minutes
from estudos.modules.today.schemas import (
    CorrectionItem,
    Minutes,
    NewItem,
    ReviewItem,
    TodayOut,
)
from estudos.modules.users.clock import local_today
from estudos.modules.users.models import User


async def _pick_enrollment(
    session: AsyncSession, user: User, subject_id: UUID | None
) -> Enrollment:
    stmt = select(Enrollment).where(Enrollment.user_id == user.id)
    if subject_id is not None:
        stmt = stmt.where(Enrollment.subject_id == subject_id)
    else:  # proxima prova mais proxima primeiro; sem prova futura vai para o fim
        nxt = next_exams_subquery(user.id, local_today(user))
        stmt = stmt.outerjoin(nxt, nxt.c.subject_id == Enrollment.subject_id).order_by(
            nxt.c.exam_date.asc().nulls_last(), Enrollment.created_at
        )
    enrollment = await session.scalar(stmt.limit(1))
    if enrollment is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, "Escolha uma disciplina (PUT /enrollments/{subject_id})"
        )
    return enrollment


async def build_today(
    session: AsyncSession, user: User, subject_id: UUID | None, *, redistribute: bool
) -> TodayOut:
    enrollment = await _pick_enrollment(session, user, subject_id)
    sid = enrollment.subject_id
    now = datetime.now(UTC)

    seen = select(Attempt.question_id).where(Attempt.user_id == user.id)
    unseen = (
        select(Question.id, Question.topic_id)
        .join(Topic, Question.topic_id == Topic.id)
        .where(Topic.subject_id == sid, Question.id.not_in(seen))
        .order_by(Question.id)
    )
    unseen_rows = (await session.execute(unseen)).all()

    due_rows = (
        await session.execute(
            select(Review, Topic.name)
            .join(Topic, Review.topic_id == Topic.id)
            .where(Review.user_id == user.id, Topic.subject_id == sid, Review.due_at <= now)
            .order_by(Review.due_at)
        )
    ).all()

    mistake_rows = (
        await session.execute(
            select(Mistake, Topic.name, Attempt.question_id)
            .join(Topic, Mistake.topic_id == Topic.id)
            .join(Attempt, Mistake.attempt_id == Attempt.id)
            .where(
                Mistake.user_id == user.id,
                Topic.subject_id == sid,
                Mistake.confirmed_at.is_(None),
            )
            .order_by(Mistake.created_at)
        )
    ).all()

    demand = {"review": len(due_rows), "new": len(unseen_rows), "correction": len(mistake_rows)}
    minutes = allocate_minutes(enrollment.daily_minutes, demand if redistribute else None)
    count = {b: m // MINUTES_PER_ITEM for b, m in minutes.items()}

    used: set[UUID] = set()
    review_items: list[ReviewItem] = []
    for review, topic_name in due_rows[: count["review"]]:
        qid = next((q for q, t in unseen_rows if t == review.topic_id and q not in used), None)
        if qid is not None:
            used.add(qid)
        review_items.append(
            ReviewItem(
                topic_id=review.topic_id,
                topic_name=topic_name,
                due_at=review.due_at,
                question_id=qid,
            )
        )

    new_items = [NewItem(question_id=q, topic_id=t) for q, t in unseen_rows if q not in used][
        : count["new"]
    ]

    correction_items = [
        CorrectionItem(mistake_id=m.id, topic_id=m.topic_id, topic_name=name, question_id=qid)
        for m, name, qid in mistake_rows[: count["correction"]]
    ]

    today = local_today(user)
    exam = await next_exam(session, user.id, sid, today)
    return TodayOut(
        subject_id=sid,
        exam_date=exam[0] if exam else None,
        days_to_exam=(exam[0] - today).days if exam else None,
        exam_title=exam[1] if exam else None,
        daily_minutes=enrollment.daily_minutes,
        minutes=Minutes(**minutes),
        review=review_items,
        new=new_items,
        correction=correction_items,
    )
