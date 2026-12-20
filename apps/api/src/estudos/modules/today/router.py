from uuid import UUID

from fastapi import APIRouter

from estudos.core.deps import CurrentUser, SessionDep
from estudos.modules.today import service
from estudos.modules.today.schemas import TodayOut

router = APIRouter(prefix="/today", tags=["today"])


@router.get("", response_model=TodayOut)
async def get_today(user: CurrentUser, session: SessionDep, subject_id: UUID | None = None):
    return await service.build_today(session, user, subject_id, redistribute=False)


@router.post("/redistribute", response_model=TodayOut)
async def redistribute_today(
    user: CurrentUser, session: SessionDep, subject_id: UUID | None = None
):
    """Realoca minutos de baldes vazios (ex.: sem revisao vencida) para os que tem itens."""
    return await service.build_today(session, user, subject_id, redistribute=True)
