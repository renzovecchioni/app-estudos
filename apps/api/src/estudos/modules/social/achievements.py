"""Conquistas compartilhaveis: o servidor calcula o valor e grava um retrato imutavel.

O cliente so escolhe o tipo. Os numeros vem dos mesmos servicos que alimentam a sequencia
(`GET /activity/streak`) e as horas dos ultimos 7 dias das estatisticas (ADR 0007).
"""

from typing import Literal

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.modules.activity.service import current_streak
from estudos.modules.learn.service import global_last_7d_seconds
from estudos.modules.users import clock
from estudos.modules.users.models import User

MIN_STREAK_DAYS = 3
MIN_WEEK_MINUTES = 60
NOTHING_TO_SHARE = "Ainda nao ha o que compartilhar"


async def compute_achievement(
    session: AsyncSession, user: User, kind: Literal["streak", "week_study"]
) -> dict:
    """`{"type", "value", "unit", "computed_at"}`; abaixo do minimo, 422."""
    now = clock.utcnow()
    today = clock.local_today(user, now)
    if kind == "streak":
        value, unit, minimum = await current_streak(session, user, today), "days", MIN_STREAK_DAYS
    else:
        seconds = await global_last_7d_seconds(session, user, today)
        value, unit, minimum = seconds // 60, "minutes", MIN_WEEK_MINUTES
    if value < minimum:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, NOTHING_TO_SHARE)
    return {"type": kind, "value": value, "unit": unit, "computed_at": now.isoformat()}


def achievement_text(snapshot: dict) -> str:
    """Texto do post, montado a partir do retrato (nunca do cliente)."""
    if snapshot["type"] == "streak":
        return f"Sequência de {snapshot['value']} dias de estudo"
    hours, minutes = divmod(snapshot["value"], 60)
    parts = ([f"{hours} h"] if hours else []) + ([f"{minutes} min"] if minutes else [])
    return f"Estudei {' '.join(parts)} nos últimos 7 dias"
