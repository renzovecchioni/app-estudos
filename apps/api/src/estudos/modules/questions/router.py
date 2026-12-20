from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, status
from sqlalchemy import select

from estudos.core.deps import CurrentUser, SessionDep
from estudos.modules.attempts.models import Attempt
from estudos.modules.questions.models import Question
from estudos.modules.questions.schemas import QuestionOut, SolutionOut
from estudos.modules.subjects.models import Subject, Topic
from estudos.modules.subjects.service import get_visible_topic, visible_subjects

router = APIRouter(prefix="/questions", tags=["questions"])


@router.get("", response_model=list[QuestionOut])
async def list_questions(
    user: CurrentUser,
    session: SessionDep,
    topic_id: UUID,
    limit: int = Query(20, ge=1, le=100),
):
    await get_visible_topic(session, user, topic_id)
    rows = await session.scalars(
        select(Question).where(Question.topic_id == topic_id).order_by(Question.id).limit(limit)
    )
    return list(rows)


@router.get("/{question_id}", response_model=QuestionOut)
async def get_question(question_id: UUID, user: CurrentUser, session: SessionDep):
    question = await session.scalar(
        select(Question)
        .join(Topic, Question.topic_id == Topic.id)
        .join(Subject, Topic.subject_id == Subject.id)
        .where(Question.id == question_id, visible_subjects(user))
    )
    if question is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Questao nao encontrada")
    return question


@router.get("/{question_id}/solution", response_model=SolutionOut)
async def get_solution(question_id: UUID, user: CurrentUser, session: SessionDep):
    question = await session.scalar(
        select(Question)
        .join(Topic, Question.topic_id == Topic.id)
        .join(Subject, Topic.subject_id == Subject.id)
        .where(Question.id == question_id, visible_subjects(user))
    )
    if question is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Questao nao encontrada")
    attempted = await session.scalar(
        select(Attempt.id)
        .where(Attempt.user_id == user.id, Attempt.question_id == question_id)
        .limit(1)
    )
    if attempted is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Tente a questao antes de ver a solucao")
    return SolutionOut(
        question_id=question.id,
        correct_answer=question.correct_answer,
        short_solution=question.short_solution,
        step_solution=question.step_solution,
    )
