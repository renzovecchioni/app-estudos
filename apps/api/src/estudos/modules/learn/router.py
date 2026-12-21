from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, Query

from estudos.core.deps import CurrentUser, SessionDep
from estudos.modules.learn import service
from estudos.modules.learn.schemas import (
    AttemptItem,
    Period,
    Scope,
    ScopedQuestion,
    SubjectCard,
    SubjectOverview,
)
from estudos.modules.subjects.service import get_visible_subject

router = APIRouter(prefix="/learn", tags=["learn"])


@router.get("/subjects", response_model=list[SubjectCard])
async def list_subject_cards(user: CurrentUser, session: SessionDep):
    return await service.subject_cards(session, user)


@router.get("/subjects/{subject_id}/overview", response_model=SubjectOverview)
async def subject_overview(
    subject_id: UUID, user: CurrentUser, session: SessionDep, period: Period = "week"
):
    subject = await get_visible_subject(session, user, subject_id)
    return await service.build_overview(session, user, subject, period, datetime.now(UTC))


@router.get("/subjects/{subject_id}/questions", response_model=list[ScopedQuestion])
async def subject_questions(
    subject_id: UUID,
    user: CurrentUser,
    session: SessionDep,
    scope: Scope = "all",
    topic_id: UUID | None = None,
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0),
):
    subject = await get_visible_subject(session, user, subject_id)
    return await service.scoped_questions(session, user, subject, scope, topic_id, limit, offset)


@router.get("/subjects/{subject_id}/attempts", response_model=list[AttemptItem])
async def subject_attempts(
    subject_id: UUID,
    user: CurrentUser,
    session: SessionDep,
    limit: int = Query(50, ge=1, le=100),
    offset: int = Query(0, ge=0),
):
    subject = await get_visible_subject(session, user, subject_id)
    return await service.attempt_history(session, user, subject, limit, offset)
