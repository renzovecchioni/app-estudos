from fastapi import APIRouter, Depends, HTTPException, Response, status

from estudos.core.deps import SessionDep
from estudos.core.ratelimit import FailureLimit, rate_limit
from estudos.modules.auth import service
from estudos.modules.auth.schemas import LoginIn, RefreshIn, TokenOut
from estudos.modules.users.schemas import RegisterIn

router = APIRouter(prefix="/auth", tags=["auth"])

_INVALID = HTTPException(status.HTTP_401_UNAUTHORIZED, "Credenciais invalidas")

# Alem do limite por IP: 20 senhas erradas em 15 min travam o e-mail (existente ou nao), de
# qualquer IP. So falhas contam e pedido bloqueado nao conta, entao o bloqueio nao se estende.
login_failures = FailureLimit(20, 15 * 60)


@router.post(
    "/register",
    response_model=TokenOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(rate_limit("register", 10, 60))],
)
async def register(body: RegisterIn, session: SessionDep):
    try:
        return await service.register(session, body)
    except service.EmailTaken:
        raise HTTPException(status.HTTP_409_CONFLICT, "E-mail ja cadastrado") from None


@router.post("/login", response_model=TokenOut, dependencies=[Depends(rate_limit("login", 10, 60))])
async def login(body: LoginIn, session: SessionDep):
    email = service.normalize_email(body.email)
    try:
        return await service.login(
            session, email, body.password, before_verify=lambda: login_failures.check(email)
        )
    except service.AuthError:
        login_failures.fail(email)
        raise _INVALID from None


@router.post(
    "/refresh", response_model=TokenOut, dependencies=[Depends(rate_limit("refresh", 120, 60))]
)
async def refresh(body: RefreshIn, session: SessionDep):
    try:
        return await service.refresh(session, body.refresh_token)
    except service.AuthError:
        raise _INVALID from None


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(body: RefreshIn, session: SessionDep):
    await service.logout(session, body.refresh_token)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
