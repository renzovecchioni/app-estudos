from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

from estudos.core.deps import CurrentUser, SessionDep
from estudos.modules.subjects import service
from estudos.modules.subjects.models import Enrollment, Subject, Topic
from estudos.modules.subjects.schemas import (
    EnrollmentIn,
    EnrollmentOut,
    SubjectIn,
    SubjectOut,
    TopicIn,
    TopicOut,
)

router = APIRouter(tags=["subjects"])


def _subject_out(s: Subject, topic_count: int = 0, matched: list[str] | None = None) -> SubjectOut:
    return SubjectOut(
        id=s.id,
        name=s.name,
        is_catalog=s.owner_id is None,
        topic_count=topic_count,
        matched_topics=matched or [],
    )


@router.get("/subjects", response_model=list[SubjectOut])
async def list_subjects(
    user: CurrentUser, session: SessionDep, q: str | None = Query(default=None, max_length=100)
):
    found = await service.search_subjects(session, user, q)
    return [_subject_out(s, count, matched) for s, count, matched in found]


@router.post("/subjects", response_model=SubjectOut, status_code=status.HTTP_201_CREATED)
async def create_subject(body: SubjectIn, user: CurrentUser, session: SessionDep):
    subject = Subject(owner_id=user.id, name=body.name.strip())
    session.add(subject)
    await session.flush()
    return _subject_out(subject)


@router.get("/subjects/{subject_id}/topics", response_model=list[TopicOut])
async def list_topics(subject_id: UUID, user: CurrentUser, session: SessionDep):
    await service.get_visible_subject(session, user, subject_id)
    rows = await session.scalars(
        select(Topic).where(Topic.subject_id == subject_id).order_by(Topic.name)
    )
    return list(rows)


@router.post(
    "/subjects/{subject_id}/topics", response_model=TopicOut, status_code=status.HTTP_201_CREATED
)
async def create_topic(subject_id: UUID, body: TopicIn, user: CurrentUser, session: SessionDep):
    subject = await service.get_visible_subject(session, user, subject_id)
    if subject.owner_id != user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Disciplina do catalogo e somente leitura")
    topic = Topic(subject_id=subject.id, name=body.name.strip())
    session.add(topic)
    await session.flush()
    return topic


@router.get("/enrollments", response_model=list[EnrollmentOut])
async def list_enrollments(user: CurrentUser, session: SessionDep):
    rows = await session.scalars(
        select(Enrollment).where(Enrollment.user_id == user.id).order_by(Enrollment.exam_date)
    )
    return list(rows)


@router.put("/enrollments/{subject_id}", response_model=EnrollmentOut)
async def upsert_enrollment(
    subject_id: UUID, body: EnrollmentIn, user: CurrentUser, session: SessionDep
):
    await service.get_visible_subject(session, user, subject_id)
    stmt = (
        insert(Enrollment)
        .values(
            user_id=user.id,
            subject_id=subject_id,
            exam_date=body.exam_date,
            daily_minutes=body.daily_minutes,
        )
        .on_conflict_do_update(
            index_elements=["user_id", "subject_id"],
            set_={"exam_date": body.exam_date, "daily_minutes": body.daily_minutes},
        )
        .returning(Enrollment)
    )
    row = await session.scalar(stmt.execution_options(populate_existing=True))
    return row
