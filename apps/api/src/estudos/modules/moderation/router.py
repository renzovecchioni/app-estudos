from fastapi import APIRouter, Depends, status

from estudos.core.deps import CurrentUser, SessionDep
from estudos.core.ratelimit import rate_limit
from estudos.modules.moderation import service
from estudos.modules.moderation.schemas import ReportIn, ReportReceived

# So criar: nao existe rota de leitura de denuncias (so o operador as ve, por script).
router = APIRouter(prefix="/reports", tags=["reports"])


@router.post(
    "",
    response_model=ReportReceived,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(rate_limit("report", 10, 60))],
)
async def create_report(body: ReportIn, user: CurrentUser, session: SessionDep):
    await service.create_report(session, user, body)
    return ReportReceived()
