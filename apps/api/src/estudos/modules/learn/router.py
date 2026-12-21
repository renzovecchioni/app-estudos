from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter

from estudos.core.deps import CurrentUser, SessionDep
from estudos.modules.learn import service
from estudos.modules.learn.schemas import Period, SubjectCard, SubjectOverview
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
