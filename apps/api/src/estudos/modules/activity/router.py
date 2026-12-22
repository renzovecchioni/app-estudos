from datetime import date
from typing import Annotated

from fastapi import APIRouter, Query
from sqlalchemy import or_, select

from estudos.core.deps import CurrentUser, SessionDep
from estudos.modules.activity.models import ActivityDay
from estudos.modules.activity.schemas import DayOut, StreakOut
from estudos.modules.activity.streaks import (
    QUALIFY_QUESTIONS,
    QUALIFY_SECONDS,
    compute_streaks,
    is_active_day,
)
from estudos.modules.settings.service import get_settings
from estudos.modules.users.clock import local_today

router = APIRouter(prefix="/activity", tags=["activity"])


def _day_out(day: date, seconds: int, questions: int, goal_minutes: int) -> DayOut:
    return DayOut(
        date=day,
        studied_seconds=seconds,
        questions_answered=questions,
        active=is_active_day(seconds, questions),
        goal_met=seconds >= goal_minutes * 60,
    )


@router.get("/streak", response_model=StreakOut)
async def get_streak(user: CurrentUser, session: SessionDep):
    today = local_today(user)
    goal_minutes = (await get_settings(session, user)).daily_goal_minutes
    active_days = set(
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
    row = (
        await session.execute(
            select(ActivityDay.studied_seconds, ActivityDay.questions_answered).where(
                ActivityDay.user_id == user.id, ActivityDay.local_date == today
            )
        )
    ).first()
    current, longest = compute_streaks(active_days, today)
    return StreakOut(
        current=current,
        longest=longest,
        active_days_total=len(active_days),
        today=_day_out(today, *(row or (0, 0)), goal_minutes),
        goal_minutes=goal_minutes,
        min_seconds=QUALIFY_SECONDS,
        min_questions=QUALIFY_QUESTIONS,
    )


@router.get("/calendar", response_model=list[DayOut])
async def get_calendar(
    user: CurrentUser,
    session: SessionDep,
    month: Annotated[str, Query(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")],
):
    """Dias com registro no mes (YYYY-MM); o app preenche os dias vazios."""
    year, mon = int(month[:4]), int(month[5:])
    first = date(year, mon, 1)
    next_first = date(year + (mon == 12), mon % 12 + 1, 1)
    goal_minutes = (await get_settings(session, user)).daily_goal_minutes
    rows = (
        await session.execute(
            select(
                ActivityDay.local_date,
                ActivityDay.studied_seconds,
                ActivityDay.questions_answered,
            )
            .where(
                ActivityDay.user_id == user.id,
                ActivityDay.local_date >= first,
                ActivityDay.local_date < next_first,
            )
            .order_by(ActivityDay.local_date)
        )
    ).all()
    return [_day_out(day, seconds, questions, goal_minutes) for day, seconds, questions in rows]
