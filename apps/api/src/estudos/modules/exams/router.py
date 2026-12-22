from datetime import date, timedelta
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.deps import CurrentUser, SessionDep
from estudos.modules.exams.models import Exam
from estudos.modules.exams.schemas import MAX_EXAMS, MIN_DATE, ExamIn, ExamOut, ExamPatch
from estudos.modules.subjects.models import Subject
from estudos.modules.subjects.service import get_visible_subject
from estudos.modules.users.clock import local_today
from estudos.modules.users.models import User

router = APIRouter(prefix="/exams", tags=["exams"])


def _check_date(user: User, value: date) -> None:
    if not MIN_DATE <= value <= local_today(user) + timedelta(days=5 * 365):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "A data da prova esta fora do intervalo aceito"
        )


def _out(exam: Exam, subject_name: str, today: date) -> ExamOut:
    return ExamOut(
        id=exam.id,
        subject_id=exam.subject_id,
        subject_name=subject_name,
        title=exam.title,
        exam_date=exam.exam_date,
        days_left=(exam.exam_date - today).days,
    )


async def _own_exam(session: AsyncSession, user: User, exam_id: UUID) -> tuple[Exam, str]:
    row = (
        await session.execute(
            select(Exam, Subject.name)
            .join(Subject, Subject.id == Exam.subject_id)
            .where(Exam.id == exam_id, Exam.user_id == user.id)
        )
    ).first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Prova nao encontrada")
    return row[0], row[1]


@router.post("", response_model=ExamOut, status_code=status.HTTP_201_CREATED)
async def create_exam(body: ExamIn, user: CurrentUser, session: SessionDep):
    subject = await get_visible_subject(session, user, body.subject_id)
    _check_date(user, body.exam_date)
    # Serializa as criacoes do mesmo usuario para o limite nao ser ultrapassado.
    await session.execute(
        select(func.pg_advisory_xact_lock(func.hashtextextended(f"exams:{user.id}", 0)))
    )
    total = await session.scalar(select(func.count()).where(Exam.user_id == user.id))
    if total >= MAX_EXAMS:
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"Limite de {MAX_EXAMS} provas atingido. Apague alguma."
        )
    exam = Exam(user_id=user.id, subject_id=subject.id, title=body.title, exam_date=body.exam_date)
    session.add(exam)
    await session.flush()
    return _out(exam, subject.name, local_today(user))


@router.get("", response_model=list[ExamOut])
async def list_exams(
    user: CurrentUser,
    session: SessionDep,
    scope: Literal["upcoming", "past", "all"] = "upcoming",
):
    today = local_today(user)
    query = (
        select(Exam, Subject.name)
        .join(Subject, Subject.id == Exam.subject_id)
        .where(Exam.user_id == user.id)
    )
    if scope == "upcoming":
        query = query.where(Exam.exam_date >= today).order_by(Exam.exam_date, Exam.created_at)
    elif scope == "past":
        query = query.where(Exam.exam_date < today).order_by(Exam.exam_date.desc())
    else:
        query = query.order_by(Exam.exam_date)
    return [_out(exam, name, today) for exam, name in (await session.execute(query)).all()]


@router.patch("/{exam_id}", response_model=ExamOut)
async def update_exam(exam_id: UUID, body: ExamPatch, user: CurrentUser, session: SessionDep):
    exam, subject_name = await _own_exam(session, user, exam_id)
    changes = body.model_dump(exclude_unset=True)
    if "exam_date" in changes:
        _check_date(user, changes["exam_date"])
    for field, value in changes.items():
        setattr(exam, field, value)
    await session.flush()
    return _out(exam, subject_name, local_today(user))


@router.delete("/{exam_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_exam(exam_id: UUID, user: CurrentUser, session: SessionDep):
    exam, _ = await _own_exam(session, user, exam_id)
    await session.delete(exam)
    await session.flush()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
