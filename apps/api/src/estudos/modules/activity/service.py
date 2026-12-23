from datetime import date, datetime

from sqlalchemy import or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.modules.activity.models import ActivityDay
from estudos.modules.activity.streaks import QUALIFY_QUESTIONS, QUALIFY_SECONDS, compute_streaks
from estudos.modules.users.clock import local_date
from estudos.modules.users.models import User


async def _add(
    session: AsyncSession, user: User, moment: datetime, *, seconds: int, questions: int
) -> None:
    """Soma no dia local de `moment`. Upsert atomico: nunca le e regrava (sem perda sob
    concorrencia). O dia e gravado agora e nunca recalculado."""
    stmt = insert(ActivityDay).values(
        user_id=user.id,
        local_date=local_date(user, moment),
        studied_seconds=seconds,
        questions_answered=questions,
    )
    await session.execute(
        stmt.on_conflict_do_update(
            index_elements=["user_id", "local_date"],
            set_={
                "studied_seconds": ActivityDay.studied_seconds + stmt.excluded.studied_seconds,
                "questions_answered": (
                    ActivityDay.questions_answered + stmt.excluded.questions_answered
                ),
            },
        )
    )


async def record_study(session: AsyncSession, user: User, started_at: datetime, seconds: int):
    """Tempo estudado conta no dia em que a sessao COMECOU (no fuso do usuario)."""
    await _add(session, user, started_at, seconds=seconds, questions=0)


async def record_question(session: AsyncSession, user: User, when: datetime) -> None:
    await _add(session, user, when, seconds=0, questions=1)


async def active_days(session: AsyncSession, user: User) -> set[date]:
    """Dias locais que cumprem a regra de dia ativo (mesma regra de `streaks.is_active_day`)."""
    return set(
        await session.scalars(
            select(ActivityDay.local_date).where(
                ActivityDay.user_id == user.id,
                or_(
                    ActivityDay.studied_seconds >= QUALIFY_SECONDS,
                    ActivityDay.questions_answered >= QUALIFY_QUESTIONS,
                ),
            )
        )
    )


async def current_streak(session: AsyncSession, user: User, today: date) -> int:
    """Sequencia atual de dias ativos: o mesmo numero de `GET /activity/streak`."""
    return compute_streaks(await active_days(session, user), today)[0]
