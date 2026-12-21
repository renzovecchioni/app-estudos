from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Response, status
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert

from estudos.core.deps import CurrentUser, SessionDep
from estudos.modules.attempts.models import Attempt
from estudos.modules.questions.models import Question, SavedQuestion
from estudos.modules.questions.schemas import QuestionIn, QuestionOut, SolutionOut
from estudos.modules.subjects.models import Subject, Topic
from estudos.modules.subjects.service import get_visible_topic, visible_subjects

router = APIRouter(prefix="/questions", tags=["questions"])


async def _visible_question(session: SessionDep, user: CurrentUser, question_id: UUID) -> Question:
    question = await session.scalar(
        select(Question)
        .join(Topic, Question.topic_id == Topic.id)
        .join(Subject, Topic.subject_id == Subject.id)
        .where(Question.id == question_id, visible_subjects(user))
    )
    if question is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Questao nao encontrada")
    return question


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
    question = await _visible_question(session, user, question_id)
    return question


@router.get("/{question_id}/solution", response_model=SolutionOut)
async def get_solution(question_id: UUID, user: CurrentUser, session: SessionDep):
    question = await _visible_question(session, user, question_id)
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


@router.post("", response_model=QuestionOut, status_code=status.HTTP_201_CREATED)
async def create_question(body: QuestionIn, user: CurrentUser, session: SessionDep):
    topic = await get_visible_topic(session, user, body.topic_id)
    subject = await session.get(Subject, topic.subject_id)
    if subject is None or subject.owner_id != user.id:
        # Materia do catalogo e somente leitura: questao do banco nao se mistura com a do usuario.
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "So e possivel criar questoes em materia propria"
        )
    question = Question(
        topic_id=topic.id,
        statement=body.statement,
        choices=body.choices,
        correct_answer=body.correct_answer,
        short_solution=body.short_solution,
        step_solution=body.step_solution,
        source="Autoral (usuário)",
        license=None,
        created_by=user.id,
    )
    session.add(question)
    await session.flush()
    return question


@router.put("/{question_id}/saved", status_code=status.HTTP_204_NO_CONTENT)
async def save_question(question_id: UUID, user: CurrentUser, session: SessionDep):
    await _visible_question(session, user, question_id)
    await session.execute(
        insert(SavedQuestion)
        .values(user_id=user.id, question_id=question_id)
        .on_conflict_do_nothing(constraint="saved_questions_user_id_question_id_key")
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/{question_id}/saved", status_code=status.HTTP_204_NO_CONTENT)
async def unsave_question(question_id: UUID, user: CurrentUser, session: SessionDep):
    await _visible_question(session, user, question_id)
    await session.execute(
        delete(SavedQuestion).where(
            SavedQuestion.user_id == user.id, SavedQuestion.question_id == question_id
        )
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
