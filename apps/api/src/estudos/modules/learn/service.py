"""Consultas de leitura da aba Aprender. Definicoes das metricas: ADR 0006."""

from uuid import UUID

from sqlalchemy import case, distinct, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.modules.attempts.models import Attempt
from estudos.modules.learn.schemas import SubjectCard
from estudos.modules.questions.models import Question
from estudos.modules.study.models import StudySession
from estudos.modules.subjects.models import Enrollment, Subject, Topic
from estudos.modules.users.models import User


async def subject_cards(session: AsyncSession, user: User) -> list[SubjectCard]:
    rows = (
        await session.execute(
            select(Enrollment, Subject)
            .join(Subject, Enrollment.subject_id == Subject.id)
            .where(Enrollment.user_id == user.id)
            .order_by(Subject.name)
        )
    ).all()
    if not rows:
        return []
    ids = [subject.id for _, subject in rows]

    topic_counts = dict(
        (
            await session.execute(
                select(Topic.subject_id, func.count(Topic.id))
                .where(Topic.subject_id.in_(ids))
                .group_by(Topic.subject_id)
            )
        ).all()
    )
    question_counts = dict(
        (
            await session.execute(
                select(Topic.subject_id, func.count(Question.id))
                .join(Question, Question.topic_id == Topic.id)
                .where(Topic.subject_id.in_(ids))
                .group_by(Topic.subject_id)
            )
        ).all()
    )
    attempts: dict[UUID, tuple[int, int, int]] = {
        sid: (answered, correct, mastered)
        for sid, answered, correct, mastered in (
            await session.execute(
                select(
                    Topic.subject_id,
                    func.count(Attempt.id),
                    func.coalesce(func.sum(case((Attempt.is_correct, 1), else_=0)), 0),
                    func.count(distinct(Attempt.question_id)).filter(Attempt.is_correct),
                )
                .join(Question, Question.topic_id == Topic.id)
                .join(Attempt, Attempt.question_id == Question.id)
                .where(Topic.subject_id.in_(ids), Attempt.user_id == user.id)
                .group_by(Topic.subject_id)
            )
        ).all()
    }
    seconds = dict(
        (
            await session.execute(
                select(StudySession.subject_id, func.sum(StudySession.studied_seconds))
                .where(StudySession.user_id == user.id, StudySession.subject_id.in_(ids))
                .group_by(StudySession.subject_id)
            )
        ).all()
    )

    cards = []
    for enrollment, subject in rows:
        answered, correct, mastered = attempts.get(subject.id, (0, 0, 0))
        total_questions = question_counts.get(subject.id, 0)
        cards.append(
            SubjectCard(
                subject_id=subject.id,
                name=subject.name,
                is_catalog=subject.owner_id is None,
                exam_date=enrollment.exam_date,
                daily_minutes=enrollment.daily_minutes,
                topic_count=topic_counts.get(subject.id, 0),
                studied_seconds=int(seconds.get(subject.id, 0)),
                answered=answered,
                correct=int(correct),
                accuracy=int(correct) / answered if answered else None,
                progress=mastered / total_questions if total_questions else None,
            )
        )
    return cards
