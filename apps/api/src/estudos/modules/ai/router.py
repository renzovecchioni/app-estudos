from fastapi import APIRouter, Depends

from estudos.core.deps import CurrentUser, SessionDep
from estudos.core.ratelimit import rate_limit
from estudos.modules.ai import quota
from estudos.modules.ai.schemas import UsageOut

router = APIRouter(prefix="/ai", tags=["ai"])


@router.get(
    "/usage", response_model=UsageOut, dependencies=[Depends(rate_limit("ai_usage", 60, 60))]
)
async def get_usage(user: CurrentUser, session: SessionDep):
    """Cotas do usuario. Funciona sem consentimento de IA e sem chave configurada."""
    return await quota.snapshot(session, user)
