from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from sqlalchemy import select

from estudos.core.db import SessionLocal
from estudos.modules.attempts.models import Attempt
from estudos.modules.learn.service import build_overview
from estudos.modules.study.models import StudySession
from estudos.modules.subjects.models import Subject
from estudos.modules.users.models import User
from tests.conftest import auth


async def _user_id(email: str) -> UUID:
    async with SessionLocal() as s:
        return await s.scalar(select(User.id).where(User.email == email))


async def _insert_session(user_id, subject_id, started_at, seconds=600):
    async with SessionLocal() as s:
        s.add(
            StudySession(
                user_id=user_id,
                subject_id=UUID(str(subject_id)),
                started_at=started_at,
                ended_at=started_at + timedelta(seconds=seconds),
                studied_seconds=seconds,
                client_id=uuid4(),
            )
        )
        await s.commit()


async def _insert_attempt(user_id, question_id, correct, created_at):
    async with SessionLocal() as s:
        s.add(
            Attempt(
                user_id=user_id,
                question_id=UUID(str(question_id)),
                answer="B" if correct else "A",
                is_correct=correct,
                created_at=created_at,
            )
        )
        await s.commit()


async def _get(client, tokens, subject_id, period=None):
    params = {"period": period} if period else {}
    return await client.get(
        f"/learn/subjects/{subject_id}/overview", params=params, headers=auth(tokens)
    )


async def _answer(client, tokens, question_id, answer):
    r = await client.post(
        "/attempts", json={"question_id": question_id, "answer": answer}, headers=auth(tokens)
    )
    assert r.status_code == 201, r.text


async def test_empty_user_has_nulls_and_zero_series(client, ana, catalog):
    r = await _get(client, ana, catalog["subject_id"])
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["period"] == "week"
    assert body["answered"] == 0 and body["accuracy"] is None
    assert body["first_try"] == {"total": 0, "correct": 0, "rate": None}
    assert body["studied_seconds_total"] == 0 and body["studied_seconds_last_7d"] == 0
    assert body["series"]["granularity"] == "day"
    assert len(body["series"]["points"]) == 7
    assert all(p["seconds"] == 0 for p in body["series"]["points"])


async def test_counts_by_period(client, ana, catalog):
    uid = await _user_id("ana@example.com")
    q = catalog["question_ids"]
    await _insert_attempt(uid, q[0], True, datetime.now(UTC) - timedelta(days=10))
    await _answer(client, ana, q[1], "B")
    week = (await _get(client, ana, catalog["subject_id"], "week")).json()
    month = (await _get(client, ana, catalog["subject_id"], "month")).json()
    full = (await _get(client, ana, catalog["subject_id"], "all")).json()
    assert week["answered"] == 1
    assert month["answered"] == 2
    assert full["answered"] == 2
    assert (month["correct"], month["incorrect"]) == (2, 0)


async def test_studied_totals_ignore_period(client, ana, catalog):
    uid = await _user_id("ana@example.com")
    sid = catalog["subject_id"]
    await _insert_session(uid, sid, datetime.now(UTC) - timedelta(days=40), 1000)
    await _insert_session(uid, sid, datetime.now(UTC) - timedelta(hours=2), 500)
    for period in ("week", "month", "all"):
        body = (await _get(client, ana, sid, period)).json()
        assert body["studied_seconds_total"] == 1500, period
        assert body["studied_seconds_last_7d"] == 500, period


async def test_first_try_only_counts_first_attempt_per_question(client, ana, catalog):
    q = catalog["question_ids"]
    await _answer(client, ana, q[0], "A")  # 1a tentativa errada
    await _answer(client, ana, q[0], "B")  # 2a certa: nao conta como primeira
    await _answer(client, ana, q[1], "B")  # 1a certa
    body = (await _get(client, ana, catalog["subject_id"])).json()
    assert body["answered"] == 3
    assert body["first_try"]["total"] == 2
    assert body["first_try"]["correct"] == 1
    assert body["first_try"]["rate"] == 0.5


async def test_topics_include_unattempted_topics(client, ana, catalog):
    await _answer(client, ana, catalog["question_ids"][0], "B")
    topics = (await _get(client, ana, catalog["subject_id"])).json()["topics"]
    assert [t["name"] for t in topics] == ["Eventos independentes", "Probabilidade condicional"]
    unattempted, attempted = topics
    assert unattempted["answered"] == 0 and unattempted["accuracy"] is None
    assert attempted["answered"] == 1 and attempted["accuracy"] == 1.0
    assert attempted["progress"] is not None and attempted["progress"] > 0


async def _direct_overview(email, subject_id, tz, now, period="week"):
    async with SessionLocal() as s:
        user = await s.scalar(select(User).where(User.email == email))
        subject = await s.get(Subject, UUID(str(subject_id)))
        s.expunge(user)
        user.timezone = tz
        return await build_overview(s, user, subject, period, now)


async def test_series_uses_user_timezone(client, ana, catalog):
    uid = await _user_id("ana@example.com")
    sid = catalog["subject_id"]
    now = datetime(2026, 3, 10, 12, 0, tzinfo=UTC)
    await _insert_session(uid, sid, datetime(2026, 3, 10, 1, 30, tzinfo=UTC), 600)

    sp = await _direct_overview("ana@example.com", sid, "America/Sao_Paulo", now)
    by_day = {p.date: p.seconds for p in sp.series.points}
    assert by_day["2026-03-09"] == 600 and by_day["2026-03-10"] == 0

    utc = await _direct_overview("ana@example.com", sid, "UTC", now)
    by_day = {p.date: p.seconds for p in utc.series.points}
    assert by_day["2026-03-10"] == 600 and by_day["2026-03-09"] == 0


async def test_week_has_exactly_7_local_days(client, ana, catalog):
    now = datetime(2026, 3, 10, 2, 0, tzinfo=UTC)  # em Sao Paulo ainda e dia 9
    out = await _direct_overview("ana@example.com", catalog["subject_id"], "America/Sao_Paulo", now)
    days = [p.date for p in out.series.points]
    assert days == [f"2026-03-{d:02d}" for d in range(3, 10)]
    month = await _direct_overview(
        "ana@example.com", catalog["subject_id"], "America/Sao_Paulo", now, "month"
    )
    assert len(month.series.points) == 30 and month.series.points[-1].date == "2026-03-09"


async def test_all_period_buckets_by_month(client, ana, catalog):
    uid = await _user_id("ana@example.com")
    sid = catalog["subject_id"]
    now = datetime(2026, 5, 15, 12, 0, tzinfo=UTC)
    await _insert_session(uid, sid, datetime(2026, 2, 20, 15, 0, tzinfo=UTC), 300)
    await _insert_session(uid, sid, datetime(2026, 2, 25, 15, 0, tzinfo=UTC), 200)
    await _insert_session(uid, sid, datetime(2026, 4, 2, 15, 0, tzinfo=UTC), 100)
    out = await _direct_overview("ana@example.com", sid, "UTC", now, "all")
    assert out.series.granularity == "month"
    assert [(p.date, p.seconds) for p in out.series.points] == [
        ("2026-02-01", 500),
        ("2026-03-01", 0),
        ("2026-04-01", 100),
        ("2026-05-01", 0),
    ]


async def test_all_period_without_sessions_has_empty_series(client, ana, catalog):
    body = (await _get(client, ana, catalog["subject_id"], "all")).json()
    assert body["series"] == {"granularity": "month", "points": []}


async def test_invalid_period_is_422(client, ana, catalog):
    assert (await _get(client, ana, catalog["subject_id"], "year")).status_code == 422


async def test_other_users_subject_is_404(client, ana, bia):
    own = (await client.post("/subjects", json={"name": "Minha"}, headers=auth(bia))).json()
    assert (await _get(client, ana, own["id"])).status_code == 404


async def test_custom_subject_without_topics(client, ana):
    own = (await client.post("/subjects", json={"name": "Minha"}, headers=auth(ana))).json()
    body = (await _get(client, ana, own["id"])).json()
    assert body["topics"] == [] and body["answered"] == 0 and body["accuracy"] is None


async def test_overview_ignores_other_users_data(client, ana, bia, catalog):
    await _answer(client, bia, catalog["question_ids"][0], "B")
    uid = await _user_id("bia@example.com")
    await _insert_session(uid, catalog["subject_id"], datetime.now(UTC) - timedelta(hours=1))
    body = (await _get(client, ana, catalog["subject_id"])).json()
    assert body["answered"] == 0 and body["studied_seconds_total"] == 0
