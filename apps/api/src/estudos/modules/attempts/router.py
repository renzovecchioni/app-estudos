from fastapi import APIRouter, status

from estudos.core.deps import CurrentUser, SessionDep
from estudos.modules.attempts import service
from estudos.modules.attempts.schemas import AttemptIn, AttemptOut

router = APIRouter(prefix="/attempts", tags=["attempts"])


@router.post("", response_model=AttemptOut, status_code=status.HTTP_201_CREATED)
async def create_attempt(body: AttemptIn, user: CurrentUser, session: SessionDep):
    return await service.record_attempt(session, user, body)
