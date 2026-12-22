import asyncio
from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

from sqlalchemy import select

from estudos.core.db import SessionLocal
from estudos.modules.activity.models import ActivityDay
from estudos.modules.users import clock
from estudos.modules.users.models import User
from tests.conftest import auth

SP = timedelta(hours=-3)  # America/Sao_Paulo (padrao dos usuarios de teste)


async def _days(email: str | None = None) -> dict[date, tuple[int, int]]:
    async with SessionLocal() as s:
        stmt = select(ActivityDay)
        if email:
            stmt = stmt.join(User, User.id == ActivityDay.user_id).where(User.email == email)
        rows = (await s.scalars(stmt)).all()
        return {r.local_date: (r.studied_seconds, r.questions_answered) for r in rows}


def _session_body(subject_id, started: datetime, seconds: int, client_id=None) -> dict:
    return {
        "client_id": str(client_id or uuid4()),
        "subject_id": subject_id,
        "started_at": started.isoformat(),
        "ended_at": (started + timedelta(seconds=seconds)).isoformat(),
        "studied_seconds": seconds,
    }


def _utc_day_start(days_ago: int) -> datetime:
    base = datetime.now(UTC) - timedelta(days=days_ago)
    return base.replace(hour=0, minute=0, second=0, microsecond=0)


async def _attempt(client, tokens, catalog, i=0):
    r = await client.post(
        "/attempts",
        json={"question_id": catalog["question_ids"][i % 3], "answer": "x", "seconds": 5},
        headers=auth(tokens),
    )
    assert r.status_code == 201, r.text


async def test_session_counts_on_local_day(client, ana, catalog):
    started = _utc_day_start(2) + timedelta(hours=1, minutes=30)  # 01h30 UTC
    r = await client.post(
        "/study-sessions",
        json=_session_body(catalog["subject_id"], started, 600),
        headers=auth(ana),
    )
    assert r.status_code == 201, r.text
    # 22h30 do dia anterior em Sao Paulo
    assert await _days() == {(started + SP).date(): (600, 0)}
    assert (started + SP).date() == started.date() - timedelta(days=1)


async def test_session_crossing_midnight_counts_on_start_day(client, ana, catalog):
    started = _utc_day_start(3) + timedelta(hours=2, minutes=50)  # 23h50 locais do dia anterior
    r = await client.post(
        "/study-sessions",
        json=_session_body(catalog["subject_id"], started, 1800),
        headers=auth(ana),
    )
    assert r.status_code == 201, r.text
    start_day = (started + SP).date()
    days = await _days()
    assert days == {start_day: (1800, 0)}  # nada no dia em que a sessao terminou


async def test_two_sessions_same_day_add_up(client, ana, catalog):
    base = _utc_day_start(2) + timedelta(hours=12)
    for offset, secs in ((0, 600), (3600, 900)):
        r = await client.post(
            "/study-sessions",
            json=_session_body(catalog["subject_id"], base + timedelta(seconds=offset), secs),
            headers=auth(ana),
        )
        assert r.status_code == 201
    assert await _days() == {(base + SP).date(): (1500, 0)}


async def test_replayed_session_does_not_add_again(client, ana, catalog):
    started = _utc_day_start(2) + timedelta(hours=12)
    body = _session_body(catalog["subject_id"], started, 600)
    assert (await client.post("/study-sessions", json=body, headers=auth(ana))).status_code == 201
    assert (await client.post("/study-sessions", json=body, headers=auth(ana))).status_code == 200
    assert await _days() == {(started + SP).date(): (600, 0)}


async def test_attempt_adds_one_question(client, ana, catalog, monkeypatch):
    monkeypatch.setattr(clock, "utcnow", lambda: datetime(2026, 12, 21, 15, 0, tzinfo=UTC))
    await _attempt(client, ana, catalog)
    assert await _days() == {date(2026, 12, 21): (0, 1)}
    await _attempt(client, ana, catalog, 1)
    assert await _days() == {date(2026, 12, 21): (0, 2)}


async def test_attempt_at_23_50_local_counts_on_that_local_day(client, ana, catalog, monkeypatch):
    # 02h50 UTC de 21/12 = 23h50 de 20/12 em Sao Paulo
    monkeypatch.setattr(clock, "utcnow", lambda: datetime(2026, 12, 21, 2, 50, tzinfo=UTC))
    await _attempt(client, ana, catalog)
    assert await _days() == {date(2026, 12, 20): (0, 1)}


async def test_two_users_do_not_share_rows(client, ana, bia, catalog, monkeypatch):
    monkeypatch.setattr(clock, "utcnow", lambda: datetime(2026, 12, 21, 15, 0, tzinfo=UTC))
    await _attempt(client, ana, catalog)
    await _attempt(client, bia, catalog)
    await _attempt(client, bia, catalog, 1)
    assert await _days("ana@example.com") == {date(2026, 12, 21): (0, 1)}
    assert await _days("bia@example.com") == {date(2026, 12, 21): (0, 2)}


async def test_concurrent_attempts_do_not_lose_counts(client, ana, catalog, monkeypatch):
    monkeypatch.setattr(clock, "utcnow", lambda: datetime(2026, 12, 21, 15, 0, tzinfo=UTC))
    await asyncio.gather(*(_attempt(client, ana, catalog, i) for i in range(5)))
    assert await _days() == {date(2026, 12, 21): (0, 5)}


async def test_changing_timezone_does_not_rewrite_past_days(client, ana, catalog, monkeypatch):
    monkeypatch.setattr(clock, "utcnow", lambda: datetime(2026, 12, 21, 2, 50, tzinfo=UTC))
    await _attempt(client, ana, catalog)  # 20/12 em Sao Paulo
    await client.patch("/me", json={"timezone": "Asia/Tokyo"}, headers=auth(ana))
    # a linha antiga continua em 20/12; a proxima tentativa cai no dia de Toquio (21/12)
    assert await _days() == {date(2026, 12, 20): (0, 1)}
    await _attempt(client, ana, catalog, 1)
    assert await _days() == {date(2026, 12, 20): (0, 1), date(2026, 12, 21): (0, 1)}


async def test_failed_attempt_does_not_record_activity(client, ana, catalog):
    r = await client.post(
        "/attempts",
        json={"question_id": str(uuid4()), "answer": "x", "seconds": 5},
        headers=auth(ana),
    )
    assert r.status_code == 404
    assert await _days() == {}


async def test_rejected_session_does_not_record_activity(client, ana, catalog):
    started = datetime.now(UTC) + timedelta(hours=2)  # no futuro: 422
    r = await client.post(
        "/study-sessions",
        json=_session_body(catalog["subject_id"], started, 600),
        headers=auth(ana),
    )
    assert r.status_code == 422
    assert await _days() == {}
