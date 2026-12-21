from datetime import UTC, datetime
from uuid import uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from estudos.core.db import SessionLocal
from estudos.modules.questions.models import Question, SavedQuestion
from estudos.modules.study.models import StudySession
from estudos.modules.users.models import User


async def _user_id(email: str):
    async with SessionLocal() as s:
        return await s.scalar(select(User.id).where(User.email == email))


async def test_saved_question_unique(ana, catalog):
    uid = await _user_id("ana@example.com")
    async with SessionLocal() as s:
        s.add(SavedQuestion(user_id=uid, question_id=catalog["question_ids"][0]))
        await s.commit()
    async with SessionLocal() as s:
        s.add(SavedQuestion(user_id=uid, question_id=catalog["question_ids"][0]))
        with pytest.raises(IntegrityError):
            await s.commit()


async def test_study_session_client_id_unique_per_user(ana, bia, catalog):
    ana_id, bia_id = await _user_id("ana@example.com"), await _user_id("bia@example.com")
    client_id = uuid4()
    now = datetime.now(UTC)

    def make(user_id):
        return StudySession(
            user_id=user_id,
            subject_id=catalog["subject_id"],
            started_at=now,
            ended_at=now,
            studied_seconds=60,
            client_id=client_id,
        )

    async with SessionLocal() as s:
        s.add_all([make(ana_id), make(bia_id)])  # outro usuario pode repetir o client_id
        await s.commit()
    async with SessionLocal() as s:
        s.add(make(ana_id))
        with pytest.raises(IntegrityError):
            await s.commit()


async def test_question_created_by_nullable(catalog):
    async with SessionLocal() as s:
        q = await s.get(Question, catalog["question_ids"][0])
        assert q.created_by is None
