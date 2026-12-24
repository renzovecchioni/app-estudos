import hashlib
import secrets
from datetime import UTC, datetime, timedelta
from uuid import UUID

import jwt
from pwdlib import PasswordHash

from estudos.core.config import get_settings

_hasher = PasswordHash.recommended()  # argon2id
# Hash descartavel para igualar o tempo de resposta quando o e-mail nao existe.
_DUMMY_HASH = _hasher.hash("dummy-password-for-timing")


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password: str, password_hash: str | None) -> bool:
    return _hasher.verify(password, password_hash or _DUMMY_HASH) and password_hash is not None


def create_access_token(user_id: UUID) -> str:
    s = get_settings()
    now = datetime.now(UTC)
    payload = {
        "sub": str(user_id),
        "iat": now,
        "exp": now + timedelta(minutes=s.access_token_minutes),
        "typ": "access",
    }
    return jwt.encode(payload, s.jwt_secret, algorithm=s.jwt_algorithm)


def decode_access_token(token: str) -> UUID | None:
    claims = decode_access_claims(token)
    return claims[0] if claims else None


def decode_access_claims(token: str) -> tuple[UUID, float] | None:
    """(usuario, vencimento em segundos desde a epoca) de um token de acesso valido."""
    s = get_settings()
    try:
        payload = jwt.decode(
            token, s.jwt_secret, algorithms=[s.jwt_algorithm], options={"require": ["exp", "sub"]}
        )
        if payload.get("typ") != "access":
            return None
        return UUID(payload["sub"]), float(payload["exp"])
    except (jwt.PyJWTError, ValueError):
        return None


def new_refresh_token() -> tuple[str, str]:
    """Retorna (token_em_claro, hash_para_guardar)."""
    token = secrets.token_urlsafe(48)
    return token, hash_refresh_token(token)


def hash_refresh_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def create_file_token(file_id: UUID, minutes: int = 5) -> str:
    """Link curto para baixar um arquivo sem cabecalho de autorizacao. Nunca vale como login."""
    s = get_settings()
    now = datetime.now(UTC)
    payload = {
        "sub": str(file_id),
        "iat": now,
        "exp": now + timedelta(minutes=minutes),
        "typ": "file",
    }
    return jwt.encode(payload, s.jwt_secret, algorithm=s.jwt_algorithm)


def decode_file_token(token: str) -> UUID | None:
    s = get_settings()
    try:
        payload = jwt.decode(
            token, s.jwt_secret, algorithms=[s.jwt_algorithm], options={"require": ["exp", "sub"]}
        )
        if payload.get("typ") != "file":
            return None
        return UUID(payload["sub"])
    except (jwt.PyJWTError, ValueError):
        return None
