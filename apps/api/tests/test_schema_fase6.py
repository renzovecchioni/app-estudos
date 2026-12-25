from datetime import UTC, date, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import delete, inspect, select, text
from sqlalchemy.exc import IntegrityError

from estudos.core.db import Base, SessionLocal, engine
from estudos.core.jobs import Job
from estudos.modules.ai.models import (
    AiConsent,
    AiConversation,
    AiGeneration,
    AiMessage,
    AiMessageFile,
    AiPreference,
    AiUsage,
    Recording,
    RecordingSegment,
)
from estudos.modules.files.models import File
from estudos.modules.files.service import in_use
from estudos.modules.materials.models import Flashcard, Material
from estudos.modules.social.models import Post
from estudos.modules.users.models import User

TABLES = {
    "jobs",
    "ai_consents",
    "ai_preferences",
    "ai_conversations",
    "ai_messages",
    "ai_message_files",
    "ai_usage",
    "ai_generations",
    "recordings",
    "recording_segments",
    "recording_saves",
}


async def _user_id(email: str = "ana@example.com") -> UUID:
    async with SessionLocal() as s:
        return await s.scalar(select(User.id).where(User.email == email))


async def _commit(*rows):
    async with SessionLocal() as s:
        s.add_all(rows)
        await s.commit()


async def _constraint_of_failure(*rows) -> str:
    """Nome da constraint violada: o teste prova a regra certa, nao qualquer IntegrityError."""
    async with SessionLocal() as s:
        s.add_all(rows)
        with pytest.raises(IntegrityError) as caught:
            await s.commit()
    cause = caught.value.orig.__cause__
    return cause.constraint_name


def _file(owner_id, key: str) -> File:
    return File(owner_id=owner_id, storage_key=key, mime="audio/mp4", size_bytes=1, sha256="0" * 64)


def _usage(user_id, **extra) -> AiUsage:
    values = {
        "user_id": user_id,
        "kind": "chat",
        "status": "reserved",
        "tier": "cheap",
        "est_tokens": 10,
        "input_tokens": 0,
        "output_tokens": 0,
        "minutes": 0,
        "local_day": date(2026, 12, 24),
        "local_month": date(2026, 12, 1),
        **extra,
    }
    return AiUsage(**values)


def _recording(user_id, subject_id, **extra) -> Recording:
    values = {
        "user_id": user_id,
        "subject_id": UUID(subject_id),
        "title": "Aula de probabilidade",
        "status": "created",
        "notes": [],
        "consent_at": datetime.now(UTC),
        "consent_version": "2026-12",
        "retention_days": 30,
        "language": "pt",
        **extra,
    }
    return Recording(**values)


async def _conversation(user_id, **extra) -> AiConversation:
    conversation = AiConversation(user_id=user_id, title="Duvida", message_count=0, **extra)
    await _commit(conversation)
    return conversation


async def _indexes(table: str) -> dict[str, list[str]]:
    async with engine.connect() as conn:
        found = await conn.run_sync(lambda c: inspect(c).get_indexes(table))
    return {i["name"]: i["column_names"] for i in found}


async def _count(model) -> int:
    async with SessionLocal() as s:
        return len((await s.scalars(select(model))).all())


def test_all_tables_registered_and_cleaned_by_conftest():
    # `conftest._clean` trunca `Base.metadata.sorted_tables`: so entra quem esta registrado.
    assert TABLES <= set(Base.metadata.tables)


async def test_new_columns_exist_with_false_default(ana, catalog):
    uid = await _user_id()
    material = Material(user_id=uid, subject_id=UUID(catalog["subject_id"]), kind="note", title="a")
    card = Flashcard(user_id=uid, subject_id=UUID(catalog["subject_id"]), front="f", back="b")
    post = Post(author_id=uid, kind="text", visibility="public", body="oi")
    await _commit(material, card, post)
    async with SessionLocal() as s:
        for model, row in ((Material, material), (Flashcard, card), (Post, post)):
            assert (await s.get(model, row.id)).ai_generated is False, model.__name__


async def test_status_and_kind_checks_reject_unknown_values(ana, catalog):
    uid = await _user_id()
    sid = UUID(catalog["subject_id"])
    generation = {"user_id": uid, "subject_id": sid, "params": {}, "source": {}}
    expires = datetime.now(UTC) + timedelta(days=30)

    def gen(**extra) -> AiGeneration:
        values = {
            "kind": "summary",
            "status": "queued",
            "saved_material_ids": [],
            "expires_at": expires,
            **generation,
            **extra,
        }
        return AiGeneration(**values)

    conversation = await _conversation(uid)
    cases = [
        (
            Job(kind="x", user_id=uid, payload={}, status="paused", run_after=expires),
            "ck_jobs_status",
        ),
        (_usage(uid, status="done"), "ck_ai_usage_status"),
        (_usage(uid, kind="tutor"), "ck_ai_usage_kind"),
        (gen(kind="essay"), "ck_ai_generations_kind"),
        (gen(status="done"), "ck_ai_generations_status"),
        (_recording(uid, catalog["subject_id"], status="done"), "ck_recordings_status"),
        (
            _recording(uid, catalog["subject_id"], retention_days=15),
            "ck_recordings_retention_days",
        ),
        (
            AiMessage(conversation_id=conversation.id, user_id=uid, role="system", content="x"),
            "ck_ai_messages_role",
        ),
        (
            Material(user_id=uid, subject_id=sid, kind="video", title="a"),
            "ck_materials_kind",
        ),
        (
            Material(user_id=uid, subject_id=sid, kind="note", title="a", origin="x"),
            "ck_materials_origin",
        ),
    ]
    for row, expected in cases:
        assert await _constraint_of_failure(row) == expected, expected


async def test_accepted_values_are_accepted(ana, catalog):
    uid = await _user_id()
    sid = UUID(catalog["subject_id"])
    expires = datetime.now(UTC) + timedelta(days=30)
    rows = [
        Material(user_id=uid, subject_id=sid, kind="mindmap", title="a", origin="ai"),
        Material(user_id=uid, subject_id=sid, kind="exercises", title="b", origin="recording"),
    ]
    rows += [
        _usage(uid, kind=k, status=st)
        for k in ("generation", "recording", "repair")
        for st in ("settled", "released")
    ]
    rows += [
        AiGeneration(
            user_id=uid,
            subject_id=sid,
            kind=kind,
            status="ready",
            params={},
            source={},
            saved_material_ids=[],
            expires_at=expires,
        )
        for kind in (
            "summary",
            "flashcards",
            "mindmap",
            "exercises",
            "simulado",
            "guide",
            "exam_review",
        )
    ]
    rows += [_recording(uid, catalog["subject_id"], retention_days=d) for d in (7, 30, 90)]
    await _commit(*rows)


async def test_deleting_user_cascades_all_ai_data(ana, catalog):
    uid = await _user_id()
    sid = UUID(catalog["subject_id"])
    audio, image = _file(uid, "audio-da-ana"), _file(uid, "foto-da-ana")
    await _commit(audio, image)
    usage = _usage(uid)
    await _commit(usage)
    conversation = await _conversation(uid, subject_id=sid)
    message = AiMessage(
        conversation_id=conversation.id,
        user_id=uid,
        role="user",
        content="oi",
        usage_id=usage.id,
    )
    await _commit(message)
    recording = _recording(uid, catalog["subject_id"], audio_file_id=audio.id)
    await _commit(recording)
    await _commit(
        AiConsent(user_id=uid, terms_version="2026-12", accepted_at=datetime.now(UTC)),
        AiPreference(user_id=uid, styles=["concise"]),
        AiMessageFile(message_id=message.id, file_id=image.id, position=0),
        AiGeneration(
            user_id=uid,
            subject_id=sid,
            kind="summary",
            status="queued",
            params={},
            source={},
            saved_material_ids=[],
            expires_at=datetime.now(UTC) + timedelta(days=30),
            usage_id=usage.id,
        ),
        RecordingSegment(
            recording_id=recording.id, idx=0, start_ms=0, end_ms=10, text="t", low_confidence=False
        ),
        Job(
            kind="recording",
            user_id=uid,
            payload={"id": str(recording.id)},
            status="queued",
            run_after=datetime.now(UTC),
        ),
    )
    models = (
        AiConsent,
        AiPreference,
        AiConversation,
        AiMessage,
        AiMessageFile,
        AiUsage,
        AiGeneration,
        Recording,
        RecordingSegment,
        Job,
        File,
    )
    for model in models:
        assert await _count(model) >= 1, model.__name__
    async with SessionLocal() as s:
        await s.execute(delete(User).where(User.id == uid))
        await s.commit()
    for model in models:
        assert await _count(model) == 0, model.__name__


async def test_deleting_usage_nulls_references(ana, catalog):
    uid = await _user_id()
    usage = _usage(uid)
    await _commit(usage)
    conversation = await _conversation(uid)
    message = AiMessage(
        conversation_id=conversation.id,
        user_id=uid,
        role="assistant",
        content="x",
        usage_id=usage.id,
    )
    await _commit(message)
    async with SessionLocal() as s:
        await s.execute(delete(AiUsage).where(AiUsage.id == usage.id))
        await s.commit()
    async with SessionLocal() as s:
        assert (await s.get(AiMessage, message.id)).usage_id is None


async def test_deleting_subject_or_question_nulls_conversation_links(ana, catalog):
    uid = await _user_id()
    conversation = await _conversation(
        uid,
        subject_id=UUID(catalog["subject_id"]),
        question_id=UUID(catalog["question_ids"][0]),
    )
    async with SessionLocal() as s:
        await s.execute(text("DELETE FROM questions"))
        await s.execute(text("DELETE FROM topics"))
        await s.execute(text("DELETE FROM subjects"))
        await s.commit()
    async with SessionLocal() as s:
        row = await s.get(AiConversation, conversation.id)
        assert (row.subject_id, row.question_id) == (None, None)


async def test_file_in_use_by_ai_message_or_recording_is_blocked_at_commit(ana, catalog):
    uid = await _user_id()
    image, audio = _file(uid, "imagem"), _file(uid, "audio")
    await _commit(image, audio)
    conversation = await _conversation(uid)
    message = AiMessage(conversation_id=conversation.id, user_id=uid, role="user", content="x")
    await _commit(message)
    await _commit(
        AiMessageFile(message_id=message.id, file_id=image.id, position=0),
        _recording(uid, catalog["subject_id"], audio_file_id=audio.id),
    )
    async with SessionLocal() as s:
        used = (await s.scalars(select(File.id).where(in_use()))).all()
    assert set(used) == {image.id, audio.id}
    # A FK e `NO ACTION DEFERRABLE INITIALLY DEFERRED`: o DELETE passa e o erro vem no commit.
    for target in (image, audio):
        async with SessionLocal() as s:
            await s.execute(delete(File).where(File.id == target.id))
            with pytest.raises(IntegrityError):
                await s.commit()
    assert await _count(File) == 2
    assert await _count(AiMessageFile) == 1
    assert await _count(Recording) == 1


async def test_one_file_one_use(ana):
    uid = await _user_id()
    image = _file(uid, "imagem")
    await _commit(image)
    conversation = await _conversation(uid)
    m1 = AiMessage(conversation_id=conversation.id, user_id=uid, role="user", content="a")
    m2 = AiMessage(conversation_id=conversation.id, user_id=uid, role="user", content="b")
    await _commit(m1, m2)
    await _commit(AiMessageFile(message_id=m1.id, file_id=image.id, position=0))
    name = await _constraint_of_failure(
        AiMessageFile(message_id=m2.id, file_id=image.id, position=0)
    )
    assert name == "uq_ai_message_files_file"


async def test_ai_usage_indexes_exist():
    indexes = await _indexes("ai_usage")
    assert indexes["ix_ai_usage_user_day"] == ["user_id", "local_day"]
    assert indexes["ix_ai_usage_user_month"] == ["user_id", "local_month"]
    assert (await _indexes("ai_conversations"))["ix_ai_conversations_user_updated"] == [
        "user_id",
        "updated_at",
    ]
    assert (await _indexes("ai_messages"))["ix_ai_messages_conversation_created"] == [
        "conversation_id",
        "created_at",
    ]


async def test_jobs_claim_index_exists():
    assert (await _indexes("jobs"))["ix_jobs_claim"] == ["status", "run_after"]


async def test_jobs_user_status_index_exists():
    assert (await _indexes("jobs"))["ix_jobs_user_status"] == ["user_id", "status"]


async def test_recording_segments_pk_is_recording_and_idx(ana, catalog):
    uid = await _user_id()
    recording = _recording(uid, catalog["subject_id"])
    await _commit(recording)
    async with engine.connect() as conn:
        pk = await conn.run_sync(lambda c: inspect(c).get_pk_constraint("recording_segments"))
    assert pk["constrained_columns"] == ["recording_id", "idx"]

    def segment(idx: int) -> RecordingSegment:
        return RecordingSegment(
            recording_id=recording.id, idx=idx, start_ms=0, end_ms=1, text="t", low_confidence=False
        )

    await _commit(segment(0), segment(1))
    assert await _constraint_of_failure(segment(1)) == "recording_segments_pkey"


async def test_defaults(ana):
    uid = await _user_id()
    consent = AiConsent(user_id=uid, terms_version="2026-12", accepted_at=datetime.now(UTC))
    job = Job(kind="x", user_id=uid, payload={}, status="queued", run_after=datetime.now(UTC))
    await _commit(consent, job)
    async with SessionLocal() as s:
        assert (await s.get(AiConsent, uid)).use_history is False
        row = await s.get(Job, job.id)
        assert (row.attempts, row.max_attempts) == (0, 3)
        assert (row.locked_at, row.locked_by, row.last_error, row.finished_at) == (None,) * 4
        assert row.created_at is not None
