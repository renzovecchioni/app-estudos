from datetime import UTC, date, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from estudos.core.db import SessionLocal
from estudos.modules.activity.models import ActivityDay
from estudos.modules.attempts.models import Attempt
from estudos.modules.study.models import StudySession
from estudos.modules.users import clock
from estudos.modules.users.models import User
from tests.conftest import auth

NOW = datetime(2026, 12, 21, 15, 0, tzinfo=UTC)  # 12h de 21/12 em Sao Paulo
TODAY = date(2026, 12, 21)


@pytest.fixture(autouse=True)
def fixed_now(monkeypatch):
    monkeypatch.setattr(clock, "utcnow", lambda: NOW)


async def _uid(email: str) -> UUID:
    async with SessionLocal() as s:
        return await s.scalar(select(User.id).where(User.email == email))


async def _attempt(email, question_id, correct, created_at):
    uid = await _uid(email)
    async with SessionLocal() as s:
        s.add(
            Attempt(
                user_id=uid,
                question_id=UUID(str(question_id)),
                answer="B" if correct else "A",
                is_correct=correct,
                created_at=created_at,
            )
        )
        await s.commit()


async def _session(email, subject_id, started_at, seconds=600):
    uid = await _uid(email)
    async with SessionLocal() as s:
        s.add(
            StudySession(
                user_id=uid,
                subject_id=UUID(str(subject_id)),
                started_at=started_at,
                ended_at=started_at + timedelta(seconds=seconds),
                studied_seconds=seconds,
                client_id=uuid4(),
            )
        )
        await s.commit()


async def _activity(email, day, seconds=0, questions=0):
    uid = await _uid(email)
    async with SessionLocal() as s:
        s.add(
            ActivityDay(
                user_id=uid, local_date=day, studied_seconds=seconds, questions_answered=questions
            )
        )
        await s.commit()


async def _enroll(client, tokens, subject_id):
    r = await client.put(f"/enrollments/{subject_id}", json={}, headers=auth(tokens))
    assert r.status_code == 200, r.text


async def _get(client, tokens, period=None):
    params = {"period": period} if period else {}
    r = await client.get("/learn/overview", params=params, headers=auth(tokens))
    assert r.status_code == 200, r.text
    return r.json()


async def _second_subject(client, tokens, name="Estatistica"):
    r = await client.post("/subjects", json={"name": name}, headers=auth(tokens))
    assert r.status_code == 201
    return r.json()["id"]


async def test_new_user_has_zeros_and_nulls(client, ana):
    body = await _get(client, ana)
    assert body["period"] == "week"
    assert (body["studied_seconds_total"], body["studied_seconds_last_7d"]) == (0, 0)
    assert (body["answered"], body["correct"], body["incorrect"]) == (0, 0, 0)
    assert body["accuracy"] is None
    assert body["first_try"] == {"total": 0, "correct": 0, "rate": None}
    assert body["subjects"] == []
    assert body["series"]["granularity"] == "day"
    assert len(body["series"]["points"]) == 7
    assert all(p["seconds"] == 0 for p in body["series"]["points"])
    assert body["goal"] == {"goal_minutes": 20, "days_in_period": 7, "days_met": 0, "rate": None}


async def test_two_subjects_sum_and_have_a_line_each(client, ana, catalog):
    sid = catalog["subject_id"]
    other = await _second_subject(client, ana)
    await _enroll(client, ana, sid)
    await _enroll(client, ana, other)
    q = catalog["question_ids"]
    when = NOW - timedelta(hours=2)
    await _attempt("ana@example.com", q[0], True, when)
    await _attempt("ana@example.com", q[1], False, when)
    await _session("ana@example.com", sid, NOW - timedelta(days=1), 600)
    await _session("ana@example.com", other, NOW - timedelta(days=2), 900)
    body = await _get(client, ana)
    assert (body["answered"], body["correct"], body["incorrect"]) == (2, 1, 1)
    assert body["accuracy"] == 0.5
    assert body["studied_seconds_total"] == 1500
    lines = {line["name"]: line for line in body["subjects"]}
    assert set(lines) == {"Probabilidade", "Estatistica"}
    prob, est = lines["Probabilidade"], lines["Estatistica"]
    assert (prob["answered"], prob["correct"], prob["accuracy"], prob["studied_seconds"]) == (
        2,
        1,
        0.5,
        600,
    )
    assert (est["answered"], est["correct"], est["accuracy"], est["studied_seconds"]) == (
        0,
        0,
        None,
        900,
    )


async def test_first_try_counts_only_the_first_attempt_per_question(client, ana, catalog):
    await _enroll(client, ana, catalog["subject_id"])
    q = catalog["question_ids"]
    await _attempt("ana@example.com", q[0], False, NOW - timedelta(hours=5))
    await _attempt("ana@example.com", q[0], True, NOW - timedelta(hours=4))
    await _attempt("ana@example.com", q[1], True, NOW - timedelta(hours=3))
    body = await _get(client, ana)
    assert body["answered"] == 3
    assert body["first_try"] == {"total": 2, "correct": 1, "rate": 0.5}


async def test_week_excludes_old_attempts_and_all_includes_them(client, ana, catalog):
    await _enroll(client, ana, catalog["subject_id"])
    q = catalog["question_ids"]
    await _attempt("ana@example.com", q[0], True, NOW - timedelta(days=8))
    await _attempt("ana@example.com", q[1], True, NOW - timedelta(days=1))
    assert (await _get(client, ana, "week"))["answered"] == 1
    assert (await _get(client, ana, "month"))["answered"] == 2
    assert (await _get(client, ana, "all"))["answered"] == 2


async def test_all_uses_monthly_buckets(client, ana, catalog):
    sid = catalog["subject_id"]
    await _enroll(client, ana, sid)
    await _session("ana@example.com", sid, datetime(2026, 10, 15, 15, 0, tzinfo=UTC), 600)
    await _session("ana@example.com", sid, NOW - timedelta(days=1), 300)
    series = (await _get(client, ana, "all"))["series"]
    assert series["granularity"] == "month"
    assert [(p["date"], p["seconds"]) for p in series["points"]] == [
        ("2026-10-01", 600),
        ("2026-11-01", 0),
        ("2026-12-01", 300),
    ]


async def test_goal_compliance_counts_days_that_met_the_goal(client, ana):
    await client.patch("/settings", json={"daily_goal_minutes": 5}, headers=auth(ana))
    await _activity("ana@example.com", TODAY, seconds=300)
    await _activity("ana@example.com", TODAY - timedelta(days=2), seconds=900)
    await _activity("ana@example.com", TODAY - timedelta(days=3), seconds=299)
    await _activity("ana@example.com", TODAY - timedelta(days=9), seconds=900)  # fora da semana
    goal = (await _get(client, ana))["goal"]
    assert goal == {"goal_minutes": 5, "days_in_period": 7, "days_met": 2, "rate": 2 / 7}
    month = (await _get(client, ana, "month"))["goal"]
    assert (month["days_in_period"], month["days_met"]) == (30, 3)


async def test_goal_for_all_starts_at_first_activity_day(client, ana):
    await _activity("ana@example.com", TODAY - timedelta(days=9), seconds=1200)
    goal = (await _get(client, ana, "all"))["goal"]
    assert (goal["days_in_period"], goal["days_met"]) == (10, 1)


async def test_not_enrolled_subject_is_ignored(client, ana, catalog):
    other = await _second_subject(client, ana)
    await _enroll(client, ana, other)  # so "Estatistica" matriculada
    await _attempt("ana@example.com", catalog["question_ids"][0], True, NOW - timedelta(hours=1))
    await _session("ana@example.com", catalog["subject_id"], NOW - timedelta(hours=3), 600)
    body = await _get(client, ana)
    assert body["answered"] == 0
    assert body["studied_seconds_total"] == 0
    assert [line["name"] for line in body["subjects"]] == ["Estatistica"]


async def test_users_are_isolated(client, ana, bia, catalog):
    await _enroll(client, ana, catalog["subject_id"])
    await _enroll(client, bia, catalog["subject_id"])
    await _attempt("ana@example.com", catalog["question_ids"][0], True, NOW - timedelta(hours=1))
    await _session("ana@example.com", catalog["subject_id"], NOW - timedelta(hours=3), 600)
    body = await _get(client, bia)
    assert (body["answered"], body["studied_seconds_total"]) == (0, 0)
    assert body["subjects"][0]["answered"] == 0


async def test_session_at_22_30_local_lands_on_the_right_local_day(client, ana, catalog):
    sid = catalog["subject_id"]
    await _enroll(client, ana, sid)
    # 01h30 UTC de 21/12 = 22h30 de 20/12 em Sao Paulo
    await _session("ana@example.com", sid, datetime(2026, 12, 21, 1, 30, tzinfo=UTC), 600)
    points = {p["date"]: p["seconds"] for p in (await _get(client, ana))["series"]["points"]}
    assert points["2026-12-20"] == 600
    assert points["2026-12-21"] == 0


async def test_invalid_period_is_422_and_login_required(client, ana):
    r = await client.get("/learn/overview?period=year", headers=auth(ana))
    assert r.status_code == 422
    assert (await client.get("/learn/overview")).status_code == 401
