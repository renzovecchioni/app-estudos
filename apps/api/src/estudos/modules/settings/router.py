from fastapi import APIRouter

from estudos.core.deps import CurrentUser, SessionDep
from estudos.modules.settings import service
from estudos.modules.settings.schemas import SettingsOut, SettingsPatch

router = APIRouter(prefix="/settings", tags=["settings"])


@router.get("", response_model=SettingsOut)
async def read_settings(user: CurrentUser, session: SessionDep):
    return await service.get_settings(session, user)


@router.patch("", response_model=SettingsOut)
async def patch_settings(body: SettingsPatch, user: CurrentUser, session: SessionDep):
    return await service.update_settings(session, user, body)
