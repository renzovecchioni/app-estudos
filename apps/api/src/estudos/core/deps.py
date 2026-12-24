from typing import Annotated

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.db import get_session
from estudos.core.security import decode_access_token
from estudos.modules.users.models import User

_bearer = HTTPBearer(auto_error=False)

# `scope="function"`: o codigo depois do `yield` de `get_session` (commit ou rollback) roda quando
# a funcao da rota termina, ANTES de a resposta ser enviada. No escopo padrao (`"request"`) ele
# rodava depois do envio, e o cliente que relia logo apos o 2xx via o estado antigo.
# Use sempre `SessionDep`; a sessao nao vale depois do retorno do endpoint (nem em
# `BackgroundTasks` nem em `StreamingResponse`).
SessionDep = Annotated[AsyncSession, Depends(get_session, scope="function")]


async def get_current_user(
    session: SessionDep,
    creds: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
) -> User:
    unauthorized = HTTPException(
        status.HTTP_401_UNAUTHORIZED,
        "Credenciais invalidas",
        headers={"WWW-Authenticate": "Bearer"},
    )
    if creds is None:
        raise unauthorized
    user_id = decode_access_token(creds.credentials)
    if user_id is None:
        raise unauthorized
    user = await session.get(User, user_id)
    if user is None:
        raise unauthorized
    return user


CurrentUser = Annotated[User, Depends(get_current_user)]
