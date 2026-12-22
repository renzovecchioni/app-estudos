from datetime import UTC, date, datetime, timedelta

import pytest
from sqlalchemy import select

from estudos.core.db import SessionLocal
from estudos.modules.activity.models import ActivityDay
from estudos.modules.users import clock
from estudos.modules.users.models import User
from tests.conftest import auth

NOW = datetime(2026, 12, 21, 15, 0, tzinfo=UTC)  # 12h de 21/12 em Sao Paulo
TODAY = date(2026, 12, 21)


@pytest.fixture(autouse=True)
def fixed_now(monkeypatch):
    monkeypatch.setattr(clock, "utcnow", lambda: NOW)


async def _put(email: str, day: date, seconds: int = 0, questions: int = 0) -> None:
    async with SessionLocal() as s:
        uid = await s.scalar(select(User.id).where(User.email == email))
        s.add(
            ActivityDay(
                user_id=uid, local_date=day, studied_seconds=seconds, questions_answered=questions
            )
        )
        await s.commit()


async def _streak(client, tokens):
    r = await client.get("/activity/streak", headers=auth(tokens))
    assert r.status_code == 200, r.text
    return r.json()


async def test_new_user_has_empty_streak(client, ana):
    body = await _streak(client, ana)
    assert body == {
        "current": 0,
        "longest": 0,
        "active_days_total": 0,
        "today": {
            "date": "2026-12-21",
            "studied_seconds": 0,
            "questions_answered": 0,
            "active": False,
            "goal_met": False,
        },
        "goal_minutes": 20,
        "min_seconds": 300,
        "min_questions": 5,
    }


async def test_streak_computed_from_rows(client, ana):
    for off in (0, 1, 2, 10, 11, 12, 13):
        await _put("ana@example.com", TODAY - timedelta(days=off), seconds=600)
    body = await _streak(client, ana)
    assert (body["current"], body["longest"], body["active_days_total"]) == (3, 4, 7)
    assert body["today"]["studied_seconds"] == 600 and body["today"]["active"] is True


async def test_streak_alive_when_only_yesterday_is_active(client, ana):
    await _put("ana@example.com", TODAY - timedelta(days=1), questions=5)
    await _put("ana@example.com", TODAY - timedelta(days=2), questions=5)
    body = await _streak(client, ana)
    assert (body["current"], body["longest"]) == (2, 2)
    assert body["today"]["active"] is False


async def test_short_day_does_not_count(client, ana):
    await _put("ana@example.com", TODAY, seconds=240, questions=4)  # 4 min e 4 questoes
    await _put("ana@example.com", TODAY - timedelta(days=1), seconds=300)
    body = await _streak(client, ana)
    assert body["active_days_total"] == 1
    assert body["current"] == 1  # so ontem; hoje ainda nao qualificou
    assert body["today"]["active"] is False


async def test_goal_met_follows_configured_goal(client, ana):
    await _put("ana@example.com", TODAY, seconds=30 * 60)
    assert (await _streak(client, ana))["today"]["goal_met"] is True  # meta padrao: 20 min
    await client.patch("/settings", json={"daily_goal_minutes": 45}, headers=auth(ana))
    body = await _streak(client, ana)
    assert body["goal_minutes"] == 45
    assert body["today"]["goal_met"] is False
    assert body["today"]["active"] is True


async def test_streak_uses_local_today(client, ana, monkeypatch):
    # 23h UTC de 21/12 ja e 22/12 em Toquio
    monkeypatch.setattr(clock, "utcnow", lambda: datetime(2026, 12, 21, 23, 0, tzinfo=UTC))
    await client.patch("/me", json={"timezone": "Asia/Tokyo"}, headers=auth(ana))
    await _put("ana@example.com", date(2026, 12, 21), seconds=600)
    body = await _streak(client, ana)
    assert body["today"]["date"] == "2026-12-22"
    assert body["today"]["active"] is False
    assert body["current"] == 1  # 21/12 e "ontem" local: a sequencia ainda esta viva


async def test_calendar_returns_only_requested_month_and_own_rows(client, ana, bia):
    await _put("ana@example.com", date(2026, 11, 30), seconds=600)
    await _put("ana@example.com", date(2026, 12, 1), seconds=1200, questions=2)
    await _put("ana@example.com", date(2026, 12, 31), questions=6)
    await _put("ana@example.com", date(2027, 1, 1), seconds=600)
    await _put("bia@example.com", date(2026, 12, 15), seconds=600)
    r = await client.get("/activity/calendar?month=2026-12", headers=auth(ana))
    assert r.status_code == 200
    assert r.json() == [
        {
            "date": "2026-12-01",
            "studied_seconds": 1200,
            "questions_answered": 2,
            "active": True,
            "goal_met": True,
        },
        {
            "date": "2026-12-31",
            "studied_seconds": 0,
            "questions_answered": 6,
            "active": True,
            "goal_met": False,
        },
    ]
    r = await client.get("/activity/calendar?month=2026-12", headers=auth(bia))
    assert [d["date"] for d in r.json()] == ["2026-12-15"]


async def test_calendar_empty_month(client, ana):
    r = await client.get("/activity/calendar?month=2026-02", headers=auth(ana))
    assert r.status_code == 200 and r.json() == []


@pytest.mark.parametrize("month", ["2026-13", "abc", "2026-00", "26-12", "2026-1", ""])
async def test_invalid_month_is_422(client, ana, month):
    r = await client.get("/activity/calendar", params={"month": month}, headers=auth(ana))
    assert r.status_code == 422


async def test_calendar_requires_month(client, ana):
    assert (await client.get("/activity/calendar", headers=auth(ana))).status_code == 422


async def test_requires_login(client):
    assert (await client.get("/activity/streak")).status_code == 401
    assert (await client.get("/activity/calendar?month=2026-12")).status_code == 401
