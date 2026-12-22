import importlib.util
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from sqlalchemy import delete, select, text
from sqlalchemy.exc import IntegrityError

from estudos.core.db import SessionLocal
from estudos.modules.activity.models import ActivityDay
from estudos.modules.attempts.models import Attempt
from estudos.modules.exams.models import Exam
from estudos.modules.settings.models import UserSettings
from estudos.modules.study.models import StudySession
from estudos.modules.subjects.models import Enrollment, Subject
from estudos.modules.users.models import User

VERSIONS = Path(__file__).resolve().parents[1] / "alembic" / "versions"


async def _user_id(email: str):
    async with SessionLocal() as s:
        return await s.scalar(select(User.id).where(User.email == email))


def _migration():
    (path,) = VERSIONS.glob("*_produtividade.py")
    spec = importlib.util.spec_from_file_location("migration_produtividade", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


async def _commit_fails(*rows):
    async with SessionLocal() as s:
        s.add_all(rows)
        with pytest.raises(IntegrityError):
            await s.commit()


@pytest.mark.parametrize("goal", [4, 601])
async def test_settings_goal_check(ana, goal):
    await _commit_fails(
        UserSettings(user_id=await _user_id("ana@example.com"), daily_goal_minutes=goal)
    )


@pytest.mark.parametrize("value", ["7:00", "24:00", "19:60", "abc"])
async def test_settings_reminder_time_check(ana, value):
    await _commit_fails(
        UserSettings(user_id=await _user_id("ana@example.com"), reminder_time=value)
    )


async def test_settings_defaults(ana):
    uid = await _user_id("ana@example.com")
    async with SessionLocal() as s:
        s.add(UserSettings(user_id=uid))
        await s.commit()
    async with SessionLocal() as s:
        row = await s.get(UserSettings, uid)
        assert (row.daily_goal_minutes, row.streak_enabled) == (20, False)
        assert (row.reminders_enabled, row.reminder_time) == (False, "19:00")


async def test_study_session_new_columns_and_checks(ana, catalog):
    uid = await _user_id("ana@example.com")
    now = datetime.now(UTC)

    def make(**extra):
        return StudySession(
            user_id=uid,
            subject_id=catalog["subject_id"],
            started_at=now,
            ended_at=now,
            studied_seconds=60,
            client_id=uuid4(),
            **extra,
        )

    async with SessionLocal() as s:
        s.add(make(method="custom", goal="Cap. 3", planned_seconds=1500, interruptions=2))
        s.add(make())
        await s.commit()
        rows = (await s.scalars(select(StudySession))).all()
        assert {r.method for r in rows} == {"custom", "free"}
        assert next(r for r in rows if r.method == "free").interruptions == 0
    await _commit_fails(make(method="zen"))
    await _commit_fails(make(method="custom", planned_seconds=0))
    await _commit_fails(make(interruptions=-1))


async def test_activity_day_primary_key_and_nonneg(ana):
    uid = await _user_id("ana@example.com")
    async with SessionLocal() as s:
        s.add(ActivityDay(user_id=uid, local_date=date(2026, 3, 9), studied_seconds=1))
        await s.commit()
    await _commit_fails(ActivityDay(user_id=uid, local_date=date(2026, 3, 9)))
    await _commit_fails(ActivityDay(user_id=uid, local_date=date(2026, 3, 10), studied_seconds=-1))


async def test_cascade_on_user_and_subject_delete(ana, catalog):
    uid = await _user_id("ana@example.com")
    async with SessionLocal() as s:
        s.add(
            Exam(
                user_id=uid,
                subject_id=catalog["subject_id"],
                title="P1",
                exam_date=date(2027, 1, 5),
            )
        )
        s.add(ActivityDay(user_id=uid, local_date=date(2026, 3, 9)))
        s.add(UserSettings(user_id=uid))
        await s.commit()
        await s.execute(delete(Subject).where(Subject.id == catalog["subject_id"]))
        await s.commit()
        assert (await s.scalars(select(Exam))).all() == []
        await s.execute(delete(User).where(User.id == uid))
        await s.commit()
        assert (await s.scalars(select(ActivityDay))).all() == []
        assert (await s.scalars(select(UserSettings))).all() == []


async def test_backfill_exams(ana, catalog):
    uid = await _user_id("ana@example.com")
    async with SessionLocal() as s:
        other = Subject(name="Estatistica", owner_id=None)
        s.add(other)
        await s.flush()
        s.add(
            Enrollment(user_id=uid, subject_id=catalog["subject_id"], exam_date=date(2026, 12, 25))
        )
        s.add(Enrollment(user_id=uid, subject_id=other.id, exam_date=None))
        await s.commit()
        await s.execute(text(_migration().BACKFILL_EXAMS_SQL))
        await s.commit()
        exams = (await s.scalars(select(Exam))).all()
        assert [(e.title, e.exam_date, str(e.subject_id)) for e in exams] == [
            ("Prova", date(2026, 12, 25), catalog["subject_id"])
        ]


async def test_backfill_activity_uses_local_day(ana, catalog):
    uid = await _user_id("ana@example.com")  # fuso padrao America/Sao_Paulo (UTC-3)
    night = datetime(2026, 3, 10, 1, 30, tzinfo=UTC)  # 22:30 do dia 9 em Sao Paulo
    async with SessionLocal() as s:

        def attempt(when):
            return Attempt(
                user_id=uid,
                question_id=catalog["question_ids"][0],
                answer="B",
                is_correct=True,
                hint_used=False,
                seconds=5,
                created_at=when,
            )

        s.add_all([attempt(night), attempt(night + timedelta(hours=13, minutes=30))])
        s.add(
            StudySession(
                user_id=uid,
                subject_id=catalog["subject_id"],
                started_at=night + timedelta(minutes=10),
                ended_at=night + timedelta(minutes=20),
                studied_seconds=600,
                client_id=uuid4(),
            )
        )
        await s.commit()
        await s.execute(text(_migration().BACKFILL_ACTIVITY_SQL))
        await s.commit()
        rows = {
            r.local_date: (r.studied_seconds, r.questions_answered)
            for r in (await s.scalars(select(ActivityDay))).all()
        }
    assert rows == {date(2026, 3, 9): (600, 1), date(2026, 3, 10): (0, 1)}
