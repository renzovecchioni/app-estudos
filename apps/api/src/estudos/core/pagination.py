"""Cursor de paginacao por (data, id): base64url de `iso|uuid`, sem estado no servidor."""

import base64
import binascii
from datetime import UTC, datetime
from uuid import UUID

from fastapi import HTTPException


def encode_cursor(created_at: datetime, id: UUID) -> str:
    """Exige data com fuso (ValueError se ingenua): o cursor e comparado com timestamptz."""
    if created_at.tzinfo is None:
        raise ValueError("created_at precisa ter fuso")
    raw = f"{created_at.isoformat()}|{id}".encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode_cursor(cursor: str) -> tuple[datetime, UUID]:
    """Cursor adulterado ou de outro formato vira 422, nunca 500."""
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        raw = base64.urlsafe_b64decode(padded.encode("ascii")).decode()
        created_at, id_ = raw.split("|")
        parsed = datetime.fromisoformat(created_at)
        if parsed.tzinfo is None:  # data ingenua ou so a data: compararia no fuso do servidor
            raise ValueError("cursor sem fuso")
        # Normaliza para UTC aqui: datas nos extremos (ano 1 ou 9999 com offset) estouram na
        # conversao e, sem isso, so falhariam no banco, como erro 500.
        return parsed.astimezone(UTC), UUID(id_)
    except (ValueError, OverflowError, binascii.Error, UnicodeError) as exc:
        raise HTTPException(status_code=422, detail="Cursor invalido") from exc
