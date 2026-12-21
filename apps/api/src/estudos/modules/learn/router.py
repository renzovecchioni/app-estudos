from fastapi import APIRouter

from estudos.core.deps import CurrentUser, SessionDep
from estudos.modules.learn import service
from estudos.modules.learn.schemas import SubjectCard

router = APIRouter(prefix="/learn", tags=["learn"])


@router.get("/subjects", response_model=list[SubjectCard])
async def list_subject_cards(user: CurrentUser, session: SessionDep):
    return await service.subject_cards(session, user)
