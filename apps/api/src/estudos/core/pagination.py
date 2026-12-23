"""Cursor de paginacao por (data, id): base64url de `iso|uuid`, sem estado no servidor."""

import base64
import binascii
from datetime import datetime
from uuid import UUID

from fastapi import HTTPException


def encode_cursor(created_at: datetime, id: UUID) -> str:
    raw = f"{created_at.isoformat()}|{id}".encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode_cursor(cursor: str) -> tuple[datetime, UUID]:
    """Cursor adulterado ou de outro formato vira 422, nunca 500."""
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        raw = base64.urlsafe_b64decode(padded.encode("ascii")).decode()
        created_at, id_ = raw.split("|")
        return datetime.fromisoformat(created_at), UUID(id_)
    except (ValueError, binascii.Error, UnicodeError) as exc:
        raise HTTPException(status_code=422, detail="Cursor invalido") from exc
