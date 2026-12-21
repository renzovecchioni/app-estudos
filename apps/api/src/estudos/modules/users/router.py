from fastapi import APIRouter, HTTPException, status
from sqlalchemy.exc import IntegrityError

from estudos.core.deps import CurrentUser, SessionDep
from estudos.modules.users.policy import is_restricted_minor
from estudos.modules.users.schemas import UserOut, UserUpdate

router = APIRouter(tags=["users"])

_PLAIN_FIELDS = ("birth_date", "username", "display_name", "bio", "timezone")


@router.get("/me", response_model=UserOut)
async def get_me(user: CurrentUser):
    return user


@router.patch("/me", response_model=UserOut)
async def update_me(body: UserUpdate, user: CurrentUser, session: SessionDep):
    changes = body.model_dump(exclude_unset=True)
    for field in _PLAIN_FIELDS:
        if field in changes:
            setattr(user, field, changes[field])
    if "profile_visibility" in changes:
        user.profile_visibility = changes["profile_visibility"]
    # Invariante sobre o estado final: menor restrito nunca fica com perfil nao privado,
    # por pedido explicito (403) ou por trocar/apagar a data de nascimento (volta a privado).
    if user.profile_visibility != "private" and is_restricted_minor(user.birth_date):
        if "profile_visibility" in changes:
            raise HTTPException(
                status.HTTP_403_FORBIDDEN, "Perfil de menor de idade permanece privado"
            )
        user.profile_visibility = "private"
    try:
        await session.flush()
    except IntegrityError:
        raise HTTPException(status.HTTP_409_CONFLICT, "Nome de usuario ja em uso") from None
    return user
