from fastapi import APIRouter

from estudos.core.deps import CurrentUser, SessionDep
from estudos.modules.users.schemas import UserOut, UserUpdate

router = APIRouter(tags=["users"])


@router.get("/me", response_model=UserOut)
async def get_me(user: CurrentUser):
    return user


@router.patch("/me", response_model=UserOut)
async def update_me(body: UserUpdate, user: CurrentUser, session: SessionDep):
    if "birth_date" in body.model_fields_set:
        user.birth_date = body.birth_date
    await session.flush()
    return user
