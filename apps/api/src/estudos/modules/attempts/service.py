from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.modules.activity.service import record_question
from estudos.modules.attempts.models import Attempt
from estudos.modules.attempts.schemas import AttemptIn, AttemptOut
from estudos.modules.mistakes.models import Mistake
from estudos.modules.questions.models import Question
from estudos.modules.reviews.models import Review
from estudos.modules.reviews.scheduler import next_review
from estudos.modules.subjects.models import Subject, Topic
from estudos.modules.subjects.service import visible_subjects
from estudos.modules.users import clock
from estudos.modules.users.models import User


def _normalize(answer: str) -> str:
    return " ".join(answer.split()).casefold()


async def record_attempt(session: AsyncSession, user: User, data: AttemptIn) -> AttemptOut:
    question = await session.scalar(
        select(Question)
        .join(Topic, Question.topic_id == Topic.id)
        .join(Subject, Topic.subject_id == Subject.id)
        .where(Question.id == data.question_id, visible_subjects(user))
    )
    if question is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Questao nao encontrada")

    now = clock.utcnow()
    is_correct = _normalize(data.answer) == _normalize(question.correct_answer)
    attempt = Attempt(
        user_id=user.id,
        question_id=question.id,
        answer=data.answer,
        is_correct=is_correct,
        hint_used=data.hint_used,
        seconds=data.seconds,
        created_at=now,
    )
    session.add(attempt)
    await session.flush()
    await record_question(session, user, now)

    mistake_id = None
    if not is_correct:
        mistake = Mistake(
            user_id=user.id, attempt_id=attempt.id, topic_id=question.topic_id, created_at=now
        )
        session.add(mistake)
        await session.flush()
        mistake_id = mistake.id

    # O FOR UPDATE abaixo nao trava uma linha que ainda nao existe: dois envios simultaneos
    # no mesmo assunto tentariam criar a revisao juntos (violacao de unicidade). O lock
    # consultivo serializa por usuario e assunto ate o fim da transacao.
    await session.execute(
        select(
            func.pg_advisory_xact_lock(func.hashtextextended(f"{user.id}:{question.topic_id}", 0))
        )
    )
    review = await session.scalar(
        select(Review)
        .where(Review.user_id == user.id, Review.topic_id == question.topic_id)
        .with_for_update()
    )
    stage, due = next_review(
        review.stage if review else None,
        correct_without_hint=is_correct and not data.hint_used,
        now=now,
    )
    if review is None:
        review = Review(user_id=user.id, topic_id=question.topic_id)
        session.add(review)
    review.stage, review.due_at, review.last_result_ok = stage, due, is_correct
    await session.flush()

    return AttemptOut(
        id=attempt.id,
        is_correct=is_correct,
        correct_answer=question.correct_answer,
        short_solution=question.short_solution,
        mistake_id=mistake_id,
        review_stage=stage,
        next_review_at=due,
    )
