from fastapi import APIRouter, HTTPException, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from estudos.core.deps import CurrentUser, SessionDep
from estudos.core.text import normalize_search
from estudos.modules.communities.members import leave_public_communities
from estudos.modules.communities.service import lock_user_communities
from estudos.modules.files.models import File
from estudos.modules.files.service import FILE_IN_USE, get_owned_file, in_use
from estudos.modules.profiles.service import drop_all_follows
from estudos.modules.users.models import User
from estudos.modules.users.policy import is_restricted_minor
from estudos.modules.users.schemas import AvatarIn, UserOut, UserUpdate

router = APIRouter(tags=["users"])

_PLAIN_FIELDS = ("birth_date", "username", "display_name", "bio", "timezone")
SEARCH_TEXT_MAX = 400


def _search_text(user: User) -> str | None:
    """Nome e username juntos, normalizados como na migration (`lower(unaccent(...))`)."""
    joined = normalize_search(f"{user.display_name or ''} {user.username or ''}")
    return joined[:SEARCH_TEXT_MAX] or None


async def _enforce_minor_invariant(session: SessionDep, user: User, changes: dict) -> None:
    """Invariante sobre o estado final: menor restrito nunca fica com perfil nao privado, com
    foto de perfil, com seguimentos (como seguidor ou seguido) nem em comunidade publica. Por
    pedido explicito -> 403; por trocar/apagar a data de nascimento -> volta a privado, sem foto,
    sem seguimentos e fora das comunidades publicas, na mesma transacao.
    """
    if not is_restricted_minor(user.birth_date):
        return
    if user.profile_visibility != "private":
        if "profile_visibility" in changes:
            raise HTTPException(
                status.HTTP_403_FORBIDDEN, "Perfil de menor de idade permanece privado"
            )
        user.profile_visibility = "private"
    user.avatar_file_id = None
    await drop_all_follows(session, user.id)
    await leave_public_communities(session, user)


@router.get("/me", response_model=UserOut)
async def get_me(user: CurrentUser):
    return user


@router.patch("/me", response_model=UserOut)
async def update_me(body: UserUpdate, user: CurrentUser, session: SessionDep):
    changes = body.model_dump(exclude_unset=True)
    if is_restricted_minor(changes.get("birth_date", user.birth_date)):
        # Antes de gravar qualquer campo (ordem unica das travas). Quem estiver entrando em uma
        # comunidade ou criando uma termina antes, ou espera e le a data nova.
        await lock_user_communities(session, user.id)
    for field in _PLAIN_FIELDS:
        if field in changes:
            setattr(user, field, changes[field])
    if "interests" in changes:
        user.interests = changes["interests"] or []
    if "profile_visibility" in changes:
        user.profile_visibility = changes["profile_visibility"]
    user.search_text = _search_text(user)
    # Grava antes do invariante: as consultas dele descarregariam estes campos, e o username
    # repetido viraria 500 em vez de 409.
    try:
        await session.flush()
    except IntegrityError:
        raise HTTPException(status.HTTP_409_CONFLICT, "Nome de usuario ja em uso") from None
    await _enforce_minor_invariant(session, user, changes)
    await session.flush()
    return user


@router.put("/me/avatar", response_model=UserOut)
async def set_avatar(body: AvatarIn, user: CurrentUser, session: SessionDep):
    """Define (arquivo de imagem proprio) ou remove (`null`) a foto de perfil.

    Arquivo usado por um material ou anexo de post: 409 (apagar o material zeraria a foto, e o
    anexo passaria a ser legivel por quem so ve o perfil). Repetir a foto atual e permitido.
    """
    if body.file_id is not None:
        if is_restricted_minor(user.birth_date):
            raise HTTPException(
                status.HTTP_403_FORBIDDEN,
                "Foto de perfil so para maiores de 18 anos com data de nascimento informada",
            )
        record = await get_owned_file(session, user, body.file_id, lock=True)
        if not record.mime.startswith("image/"):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                "A foto de perfil precisa ser uma imagem (PNG, JPG ou WEBP)",
            )
        if record.id != user.avatar_file_id and await session.scalar(
            select(File.id).where(File.id == record.id, in_use())
        ):
            raise HTTPException(status.HTTP_409_CONFLICT, FILE_IN_USE)
    user.avatar_file_id = body.file_id
    await session.flush()
    return user
