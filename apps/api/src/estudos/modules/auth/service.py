from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.config import get_settings
from estudos.core.security import (
    create_access_token,
    hash_password,
    hash_refresh_token,
    new_refresh_token,
    verify_password,
)
from estudos.modules.auth.models import RefreshToken
from estudos.modules.auth.schemas import TokenOut
from estudos.modules.users.models import User
from estudos.modules.users.schemas import RegisterIn


class AuthError(Exception):
    """Credenciais ou token invalidos (mensagem generica de proposito)."""


class EmailTaken(Exception):
    pass


def normalize_email(email: str) -> str:
    return email.strip().lower()


async def _issue_tokens(session: AsyncSession, user_id: UUID) -> TokenOut:
    token, token_hash = new_refresh_token()
    session.add(
        RefreshToken(
            user_id=user_id,
            token_hash=token_hash,
            expires_at=datetime.now(UTC) + timedelta(days=get_settings().refresh_token_days),
        )
    )
    await session.flush()
    return TokenOut(access_token=create_access_token(user_id), refresh_token=token)


async def register(session: AsyncSession, data: RegisterIn) -> TokenOut:
    user = User(
        email=normalize_email(data.email),
        password_hash=hash_password(data.password),
        birth_date=data.birth_date,
    )
    session.add(user)
    try:
        await session.flush()
    except IntegrityError as exc:
        raise EmailTaken from exc
    return await _issue_tokens(session, user.id)


async def login(
    session: AsyncSession, email: str, password: str, before_verify: Callable[[], None]
) -> TokenOut:
    """`before_verify` pode recusar o pedido (limite de falhas). Ele roda depois da consulta ao
    banco e nada entre ele, a verificacao da senha e o `AuthError` pode ter `await`: e o que
    impede pedidos simultaneos de passar do limite."""
    user = await session.scalar(select(User).where(User.email == normalize_email(email)))
    before_verify()
    # verify_password roda mesmo sem usuario, para nao revelar se o e-mail existe pelo tempo
    if not verify_password(password, user.password_hash if user else None) or user is None:
        raise AuthError
    return await _issue_tokens(session, user.id)


async def refresh(session: AsyncSession, raw_token: str) -> TokenOut:
    now = datetime.now(UTC)
    row = await session.scalar(
        select(RefreshToken)
        .where(RefreshToken.token_hash == hash_refresh_token(raw_token))
        .with_for_update()
    )
    if row is None:
        raise AuthError
    if row.revoked_at is not None:
        # Reuso de token ja rotacionado: trate como roubo e derrube todas as sessoes.
        await session.execute(
            update(RefreshToken)
            .where(RefreshToken.user_id == row.user_id, RefreshToken.revoked_at.is_(None))
            .values(revoked_at=now)
        )
        await session.commit()
        raise AuthError
    if row.expires_at <= now:
        raise AuthError
    row.revoked_at = now
    return await _issue_tokens(session, row.user_id)


async def logout(session: AsyncSession, raw_token: str) -> None:
    row = await session.scalar(
        select(RefreshToken).where(RefreshToken.token_hash == hash_refresh_token(raw_token))
    )
    if row is not None and row.revoked_at is None:
        row.revoked_at = datetime.now(UTC)
