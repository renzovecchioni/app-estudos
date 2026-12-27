"""Retenção, exclusão de todos os dados de IA e a matriz de rotas."""

import asyncio
import json
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from fastapi.routing import iter_route_contexts
from sqlalchemy import delete, func, inspect, select, update

from estudos.core.db import SessionLocal, engine
from estudos.core.jobs import Job
from estudos.core.ratelimit import reset_all
from estudos.core.storage import get_storage
from estudos.modules.ai import generation, handlers, quota, retention, transcription
from estudos.modules.ai.deps import get_llm, get_transcriber
from estudos.modules.ai.models import (
    AiConsent,
    AiConversation,
    AiGeneration,
    AiMessage,
    AiMessageFile,
    AiPreference,
    AiUsage,
    Recording,
    RecordingSave,
    RecordingSegment,
)
from estudos.modules.ai.providers import registry
from estudos.modules.ai.providers.base import LLMResult, TranscriptResult
from estudos.modules.files.models import File
from estudos.modules.materials.models import Flashcard, Material
from estudos.modules.social.models import Post
from estudos.modules.users.models import User
from estudos.worker import run_once
from tests import imagens as im
from tests.ai_fakes import FakeLLM, FakeTranscriber
from tests.ai_routes import AI_ROUTES, route_id
from tests.conftest import auth
from tests.test_ai_attachments import make_pdf
from tests.test_recording_summary import output
from tests.test_recordings import (
    M4A,
    MINUTE,
    _all,
    _consented,
    _create,
    _exec,
    _row,
    _stored,
    _upload,
    _uploaded,
)
from tests.test_transcription import seg

PROVIDERS = {"llm": get_llm, "transcriber": get_transcriber}
DOCUMENT = {"title": "Força", "sections": [{"heading": "Ideia", "text": "Massa e aceleração."}]}
SECRET = "texto particular do aluno"
CONTENT = (
    AiConversation,
    AiMessage,
    AiMessageFile,
    AiGeneration,
    Recording,
    RecordingSegment,
    RecordingSave,
)


# --- apoio ---------------------------------------------------------------------------------


@pytest.fixture
def llm(fake_llm, fake_transcriber, monkeypatch):
    """Os mesmos provedores falsos na rota e no worker; a aula tem 50 minutos."""
    fake_transcriber.result = TranscriptResult(
        [seg(0, 1000)], duration_ms=50 * MINUTE, language="pt"
    )
    monkeypatch.setattr(handlers, "transcription_provider", lambda: fake_transcriber)
    monkeypatch.setattr(handlers, "generation_llm", lambda: fake_llm)
    return fake_llm


@pytest.fixture
async def ana(client, llm):
    return await _consented(client)


async def _count(model, **where) -> int:
    async with SessionLocal() as s:
        return await s.scalar(select(func.count()).select_from(model).filter_by(**where))


async def _contents() -> dict[str, int]:
    return {model.__name__: await _count(model) for model in CONTENT}


EMPTY = {model.__name__: 0 for model in CONTENT}


async def _work(hours=0) -> bool:
    return await run_once(SessionLocal, "w1", datetime.now(UTC) + timedelta(hours=hours))


async def _purge(now: datetime | None = None) -> int:
    async with SessionLocal() as s:
        done = await retention.purge_expired(s, get_storage(), now or datetime.now(UTC))
        await s.commit()
        return done


async def _maintain(now: datetime | None = None) -> None:
    async with SessionLocal() as s:
        await handlers.run_maintenance(s, get_storage(), now or datetime.now(UTC))


async def _delete_all(client, who) -> None:
    r = await client.delete("/ai/data", headers=auth(who))
    assert r.status_code == 204, r.text


async def _ok(response, status=200):
    assert response.status_code == status, response.text
    return response.json()


async def _file(client, who, data) -> str:
    r = await client.post("/files", files={"file": ("a.bin", data)}, headers=auth(who))
    return (await _ok(r, 201))["id"]


async def _chat(client, who, llm, **body) -> tuple[str, str]:
    """Uma conversa com pergunta e resposta: `(conversa, resposta)`."""
    r = await client.post("/ai/conversations", json={}, headers=auth(who))
    conversation_id = (await _ok(r, 201))["id"]
    llm.script.append("Resposta do tutor")
    r = await client.post(
        f"/ai/conversations/{conversation_id}/messages",
        json={"text": SECRET, "mode": "free"} | body,
        headers=auth(who),
    )
    return conversation_id, (await _ok(r, 201))["assistant_message"]["id"]


async def _generate(client, who) -> str:
    body = {"subject_id": who["subject_id"], "kind": "summary", "free_text": SECRET}
    r = await client.post("/ai/generations", json=body, headers=auth(who))
    return (await _ok(r, 202))["id"]


async def _generated(client, who, llm) -> str:
    generation_id = await _generate(client, who)
    llm.script.append(json.dumps(DOCUMENT))
    assert await _work()
    assert await _count(AiGeneration, id=UUID(generation_id), status="ready") == 1
    return generation_id


async def _recorded(client, who, llm) -> str:
    """Gravação pronta: transcrita e resumida."""
    rid = await _uploaded(client, who)
    llm.script.append(json.dumps(output()))
    assert await _work() and await _work()
    assert (await _row(rid)).status == "ready"
    return rid


async def _save(client, who, path, **body) -> None:
    await _ok(
        await client.post(path, json={"subject_id": who["subject_id"]} | body, headers=auth(who))
    )


async def _populate(client, who, llm) -> dict:
    """Um pouco de tudo, com parte salva na biblioteca."""
    reset_all()
    files = [await _file(client, who, im.make_png()), await _file(client, who, make_pdf(["Oi"]))]
    conversation, message = await _chat(client, who, llm, file_ids=files)
    await _save(client, who, f"/ai/messages/{message}/save-to-subject")
    generated = await _generated(client, who, llm)
    await _save(client, who, f"/ai/generations/{generated}/save")
    rid = await _recorded(client, who, llm)
    await _save(client, who, f"/recordings/{rid}/save", parts=["summary", "flashcards"])
    return {"conversation": conversation, "message": message, "recording": rid}


# --- retenção ------------------------------------------------------------------------------


async def test_purge_deletes_audio_bytes_segments_output_and_row_but_keeps_saved_materials(
    client, ana, llm
):
    rid = await _recorded(client, ana, llm)
    await _save(client, ana, f"/recordings/{rid}/save", parts=["summary", "flashcards"])
    assert len(_stored(ana)) == 1 and await _count(RecordingSegment) == 1

    due = (await _row(rid)).delete_after
    assert await _purge(due) == 0  # vence só depois do prazo
    assert await _purge(due + timedelta(seconds=1)) == 1

    assert await _contents() == EMPTY
    assert await _count(File) == 0 and _stored(ana) == []
    assert await _count(Material) == await _count(Flashcard) == 1
    [usage] = await _all(AiUsage)
    assert (usage.status, usage.minutes, usage.input_tokens) == ("settled", 50, 10)
    assert usage.ref_id is None
    assert await _purge(due + timedelta(days=1)) == 0


async def test_purge_skips_not_yet_expired_and_other_users(client, ana, llm):
    bia = await _consented(client, "bia")
    expired, mine, hers = [await _recorded(client, who, llm) for who in (ana, ana, bia)]
    now = datetime.now(UTC)
    await _exec(
        update(Recording)
        .where(Recording.id == UUID(expired))
        .values(delete_after=now - timedelta(minutes=1))
    )
    assert await _purge(now) == 1
    assert {str(row.id) for row in await _all(Recording)} == {mine, hers}
    assert await _count(RecordingSegment) == await _count(File) == 2
    assert len(_stored(ana)) == len(_stored(bia)) == 1


async def test_purge_removes_expired_drafts_but_not_saved_or_active_ones(client, ana, llm):
    draft = await _generated(client, ana, llm)
    saved = await _generated(client, ana, llm)
    await _save(client, ana, f"/ai/generations/{saved}/save")
    queued = await _generate(client, ana)
    later = datetime.now(UTC) + generation.DRAFT_TTL + timedelta(minutes=1)
    await _purge(later)
    left = {str(row.id) for row in await _all(AiGeneration)}
    assert left == {saved, queued} and draft not in left


async def test_purge_never_waits_for_a_locked_draft(client, ana, llm):
    """Esperar segurando outros rascunhos daria impasse com `DELETE /ai/data`."""
    held, free = await _generated(client, ana, llm), await _generated(client, ana, llm)
    later = datetime.now(UTC) + generation.DRAFT_TTL + timedelta(minutes=1)
    async with SessionLocal() as s:
        await s.scalar(
            select(AiGeneration.id).where(AiGeneration.id == UUID(held)).with_for_update()
        )
        async with asyncio.timeout(5):
            await _purge(later)
        assert [str(row.id) for row in await _all(AiGeneration)] == [held] != [free]
    await _purge(later)
    assert await _count(AiGeneration) == 0


async def test_recording_never_uploaded_expires_and_frees_the_slot(client, ana):
    rid = await _create(client, ana)
    created = (await _row(rid)).created_at
    assert retention.UNSENT_RECORDING_TTL == timedelta(days=7)
    assert await _purge(created + timedelta(days=7)) == 0
    assert await _purge(created + timedelta(days=7, seconds=1)) == 1
    assert await _row(rid) is None


async def test_uploaded_recording_does_not_expire_by_creation_date(client, ana, llm):
    rid = await _recorded(client, ana, llm)
    await _purge((await _row(rid)).created_at + timedelta(days=8))
    assert await _row(rid) is not None


async def test_purge_survives_a_storage_failure_and_goes_on(client, ana, llm, monkeypatch, caplog):
    for _ in range(2):
        await _recorded(client, ana, llm)

    async def fail(self, key):
        raise OSError(SECRET)

    monkeypatch.setattr(type(get_storage()), "delete", fail)
    assert await _purge(datetime.now(UTC) + timedelta(days=31)) >= 2
    assert await _count(Recording) == await _count(File) == 0
    assert SECRET not in caplog.text


async def test_one_recording_that_fails_does_not_stop_the_others(client, ana, llm, monkeypatch):
    first, second = await _create(client, ana), await _create(client, ana)
    original = retention.recordings.delete_row

    async def flaky(session, row):
        if str(row.id) == first:
            raise RuntimeError(SECRET)
        return await original(session, row)

    monkeypatch.setattr(retention.recordings, "delete_row", flaky)
    assert await _purge(datetime.now(UTC) + timedelta(days=8)) == 1
    assert [str(row.id) for row in await _all(Recording)] == [first] != [second]


async def _reserve(who, kind="chat", *, age=timedelta(0), **fields) -> UUID:
    """Uma reserva aberta há `age`, com os campos trocados por `fields`."""
    async with SessionLocal() as s:
        user = await s.get(User, UUID(who["id"]))
        reservation = await quota.reserve(s, user, kind, tier="cheap", est_tokens=9, minutes=5)
        await s.execute(
            update(AiUsage)
            .where(AiUsage.id == reservation.usage_id)
            .values(created_at=datetime.now(UTC) - age, **fields)
        )
        await s.commit()
        return reservation.usage_id


async def _status(usage_id) -> tuple[str, int]:
    async with SessionLocal() as s:
        usage = await s.get(AiUsage, usage_id)
        return usage.status, usage.minutes


async def test_purge_releases_stale_reservations_by_the_ttl_of_each_kind(client, ana):
    minute = timedelta(minutes=1)
    cases = [
        ("chat", quota.RESERVATION_TTL + minute, "released"),
        ("chat", quota.RESERVATION_TTL - minute, "reserved"),
        ("generation", quota.RESERVATION_TTL + minute, "released"),
        ("recording", quota.RESERVATION_TTL + minute, "reserved"),
        ("recording", quota.RECORDING_RESERVATION_TTL - minute, "reserved"),
        ("recording", quota.RECORDING_RESERVATION_TTL + minute, "released"),
    ]
    ids = [await _reserve(ana, kind, age=age) for kind, age, _ in cases]
    assert await _purge() == 3
    assert [(await _status(id_))[0] for id_ in ids] == [expected for *_, expected in cases]


async def test_stale_reservation_with_partial_use_is_settled_not_lost(client, ana):
    old = quota.RECORDING_RESERVATION_TTL + timedelta(minutes=1)
    usage_id = await _reserve(ana, "recording", age=old, minutes=42, model="fake")
    await _purge()
    assert await _status(usage_id) == ("settled", 42)


async def test_stale_reservation_with_a_live_job_is_left_for_the_job(client, ana, llm):
    """O resumo ainda na fila acerta os tokens na mesma entrada: fechá-la agora os perderia."""
    rid = await _uploaded(client, ana)
    assert await _work()
    await _exec(update(AiUsage).values(created_at=datetime.now(UTC) - timedelta(hours=7)))
    await _purge()
    llm.script.append(json.dumps(output()))
    assert await _work()
    [usage] = await _all(AiUsage)
    assert (usage.status, usage.minutes, usage.input_tokens) == ("settled", 50, 10)
    assert (await _row(rid)).status == "ready"


@pytest.mark.parametrize("parent", ["ready", "failed", "gone", "requeued", "running"])
async def test_orphan_repair_reservation_is_closed_by_maintenance(client, ana, llm, parent):
    generation_id = await _generate(client, ana)
    repair = await _reserve(
        ana, "repair", ref_type=generation.USAGE_REF, ref_id=UUID(generation_id)
    )
    job = {"requeued": "queued", "running": "running"}.get(parent, "done")
    await _exec(update(Job).values(status=job))
    if parent == "gone":
        await _exec(delete(AiGeneration))
    elif parent in ("ready", "failed"):
        await _exec(update(AiGeneration).values(status=parent))
    await _maintain()
    # Só um trabalho rodando ainda pode acertar o reparo.
    assert (await _status(repair))[0] == ("reserved" if parent == "running" else "released")


async def test_rerun_after_a_crash_closes_the_repair_of_the_dead_attempt(client, ana, llm):
    generation_id = await _generate(client, ana)
    repair = await _reserve(
        ana, "repair", ref_type=generation.USAGE_REF, ref_id=UUID(generation_id)
    )
    llm.script.append(json.dumps(DOCUMENT))
    assert await _work()
    assert (await _status(repair))[0] == "released"
    assert {u.kind: u.status for u in await _all(AiUsage)}["generation"] == "settled"


async def test_saving_a_generation_forgets_the_raw_text_of_the_student(client, ana, llm):
    generation_id = await _generated(client, ana, llm)
    [row] = await _all(AiGeneration)
    assert row.source["free_text"] == SECRET
    await _save(client, ana, f"/ai/generations/{generation_id}/save")
    [row] = await _all(AiGeneration)
    assert SECRET not in json.dumps(row.source, ensure_ascii=False)
    r = await client.get(f"/ai/generations/{generation_id}", headers=auth(ana))
    assert r.json()["sources_used"] and r.json()["status"] == "saved"


def test_maintenance_has_the_retention_and_both_close_lost_in_order():
    order = [
        handlers._MAINTENANCE.index(fn)
        for fn in (generation.close_lost, transcription.close_lost, retention.purge_expired)
    ]
    # O trabalho perdido fecha primeiro (com o uso parcial) e só então pode vencer.
    assert order == sorted(order) and len(handlers._MAINTENANCE) == 3


async def test_indexes_used_by_the_deletions_exist():
    async with engine.connect() as conn:

        def read(sync):
            return {
                index["name"]: (index["column_names"], bool(index["unique"]))
                for table in ("ai_usage", "ai_messages", "ai_generations", "recordings")
                for index in inspect(sync).get_indexes(table)
            }

        indexes = await conn.run_sync(read)
    assert indexes["ix_ai_usage_ref"] == (["ref_id"], False)
    assert indexes["ix_ai_messages_user"] == (["user_id"], False)
    assert indexes["ix_ai_messages_usage"] == (["usage_id"], False)
    assert indexes["ix_ai_generations_usage"] == (["usage_id"], False)
    assert indexes["ix_recordings_usage"] == (["usage_id"], False)
    assert indexes["uq_recordings_audio_file"] == (["audio_file_id"], True)


# --- apagar tudo ---------------------------------------------------------------------------


async def test_delete_all_removes_files_rows_and_storage_bytes_and_keeps_usage_without_ref(
    client, ana, llm
):
    ids = await _populate(client, ana, llm)
    await _exec(update(User).values(profile_visibility="public"))
    post = {
        "kind": "text",
        "body": "Olha isto",
        "visibility": "public",
        "ai_message_id": ids["message"],
    }
    await _ok(await client.post("/posts", json=post, headers=auth(ana)), 201)
    await _ok(await client.put("/ai/preferences", json={"styles": ["deep"]}, headers=auth(ana)))
    before = await _contents()
    assert all(before.values()) and len(_stored(ana)) == 3
    spent = [(u.kind, u.status, u.model, u.input_tokens, u.minutes) for u in await _all(AiUsage)]

    await _delete_all(client, ana)

    assert await _contents() == EMPTY
    assert await _count(File) == 0 and _stored(ana) == []
    usages = await _all(AiUsage)
    assert [(u.kind, u.status, u.model, u.input_tokens, u.minutes) for u in usages] == spent
    assert len(usages) == 3 and {u.ref_id for u in usages} == {None}
    # O que foi salvo ou publicado, as preferências e o consentimento ficam.
    assert (await _count(Material), await _count(Flashcard), await _count(Post)) == (3, 1, 1)
    assert await _count(AiPreference) == 1
    assert await _count(AiConsent, revoked_at=None) == 1


async def test_delete_all_is_idempotent_and_owner_scoped(client, ana, llm):
    bia = await _consented(client, "bia")
    await _populate(client, bia, llm)
    hers, bytes_ = await _contents(), len(_stored(bia))
    refs = [u.ref_id for u in await _all(AiUsage)]
    await _delete_all(client, ana)  # nada para apagar
    await _populate(client, ana, llm)
    for _ in range(2):
        await _delete_all(client, ana)
        assert await _contents() == hers
        assert len(_stored(bia)) == bytes_ == await _count(File) and _stored(ana) == []
    assert [u.ref_id for u in await _all(AiUsage)][:3] == refs and None not in refs


async def test_delete_all_works_after_consent_was_revoked(client, ana, llm):
    await _populate(client, ana, llm)
    assert (await client.delete("/ai/consent", headers=auth(ana))).status_code == 204
    assert (await client.get("/ai/conversations", headers=auth(ana))).status_code == 403
    await _delete_all(client, ana)
    assert await _contents() == EMPTY and _stored(ana) == []
    assert await _count(AiConsent) == 1  # a revogação continua registrada


async def test_delete_all_keeps_a_file_still_used_elsewhere(client, ana, llm):
    [png] = [await _file(client, ana, im.make_png())]
    await _chat(client, ana, llm, file_ids=[png])
    # As rotas não deixam: `in_use` é a defesa.
    material = Material(
        user_id=UUID(ana["id"]),
        subject_id=UUID(ana["subject_id"]),
        kind="image",
        title="Foto",
        file_id=UUID(png),
    )
    async with SessionLocal() as s:
        s.add(material)
        await s.commit()
    await _delete_all(client, ana)
    assert await _contents() == EMPTY
    assert await _count(Material, file_id=UUID(png)) == 1 and len(_stored(ana)) == 1


async def test_delete_data_keeps_recent_chat_reservation(client, ana):
    minute = timedelta(minutes=1)
    fields = {"ref_type": "ai_conversation"}
    ttl = quota.RESERVATION_TTL
    recent = await _reserve(ana, age=ttl - minute, ref_id=uuid4(), **fields)
    unlinked = await _reserve(ana, **fields)
    stale = await _reserve(ana, age=ttl + minute, ref_id=uuid4(), **fields)

    await _delete_all(client, ana)

    assert [(await _status(id_))[0] for id_ in (recent, unlinked, stale)] == [
        "reserved",
        "reserved",
        "released",
    ]
    assert {u.ref_id for u in await _all(AiUsage)} == {None}
    used = (await client.get("/ai/usage", headers=auth(ana))).json()
    assert (used["daily_chat"]["used"], used["monthly_tokens"]["used"]) == (2, 18)
    # A manutenção continua devolvendo a que ninguém acertar.
    await _maintain(datetime.now(UTC) + ttl + minute)
    assert {u.status for u in await _all(AiUsage)} == {"released"}


async def test_delete_all_cancels_queued_work_and_closes_reservations_once(client, ana, llm):
    rid = await _uploaded(client, ana)
    assert await _work()  # transcrita: 50 minutos já gastos, resumo na fila
    await _generate(client, ana)
    chat = await _reserve(ana, "chat", ref_type="ai_conversation", ref_id=uuid4())
    repair = await _reserve(ana, "repair", ref_type="recording", ref_id=UUID(rid))

    await _delete_all(client, ana)

    assert {job.status for job in await _all(Job)} == {"done", "cancelled"}
    found = {u.kind: (u.status, u.minutes) for u in await _all(AiUsage)}
    assert found["recording"] == ("settled", 50)
    assert found["generation"] == ("released", 0)
    assert (await _status(chat))[0] == "reserved"  # a chamada pode estar em andamento
    assert (await _status(repair))[0] == "released"
    assert await _work(1) is False and llm.calls == 0
    used = (await client.get("/ai/usage", headers=auth(ana))).json()
    assert used["daily_generations"]["used"] == 0
    assert (used["daily_chat"]["used"], used["monthly_tokens"]["used"]) == (1, 9)  # só o chat
    assert used["monthly_recording_minutes"]["used"] == 50


async def test_delete_all_survives_a_storage_failure(client, ana, llm, monkeypatch, caplog):
    await _populate(client, ana, llm)

    async def fail(self, key):
        raise OSError(SECRET)

    monkeypatch.setattr(type(get_storage()), "delete", fail)
    await _delete_all(client, ana)
    assert await _contents() == EMPTY and await _count(File) == 0
    assert SECRET not in caplog.text


async def test_bytes_are_only_deleted_after_the_commit(client, ana, llm, monkeypatch):
    await _populate(client, ana, llm)
    seen = []
    original = type(get_storage()).delete

    async def spy(self, key):
        seen.append(await _count(File))  # outra conexão: só vê o que foi confirmado
        await original(self, key)

    monkeypatch.setattr(type(get_storage()), "delete", spy)
    await _delete_all(client, ana)
    assert seen == [0, 0, 0]


async def test_user_delete_cascade_leaves_no_storage_bytes(client, ana, llm):
    """O app ainda não tem rota de excluir conta; quem a criar chama isto antes da cascata."""
    await _populate(client, ana, llm)
    await _uploaded(client, ana)
    async with SessionLocal() as s:
        user = await s.get(User, UUID(ana["id"]))
        await retention.delete_all_ai_data(s, get_storage(), user)
        await s.execute(delete(User).where(User.id == user.id))
        await s.commit()
    assert _stored(ana) == []
    for model in (*CONTENT, File, AiUsage, AiConsent, AiPreference, Job, Material):
        assert await _count(model) == 0, model.__name__


# --- apagar com trabalho em andamento ------------------------------------------------------


async def test_delete_all_during_a_transcription_discards_the_result_and_keeps_the_minutes(
    client, ana, llm, fake_transcriber, monkeypatch
):
    await _uploaded(client, ana)

    class Deleting(FakeTranscriber):
        async def transcribe(self, audio, **kwargs):
            await _delete_all(client, ana)
            [usage] = await _all(AiUsage)
            assert (usage.status, usage.ref_id) == ("reserved", None)  # o trabalho a acerta
            return await super().transcribe(audio, **kwargs)

    monkeypatch.setattr(
        handlers, "transcription_provider", lambda: Deleting(fake_transcriber.result)
    )
    assert await _work()
    assert await _contents() == EMPTY and await _count(File) == 0 and _stored(ana) == []
    assert [(u.status, u.minutes, u.ref_id) for u in await _all(AiUsage)] == [("settled", 50, None)]
    assert await _work(1) is False


class DeletingLLM(FakeLLM):
    """Apaga tudo no meio da chamada; `repair`: só na segunda."""

    def __init__(self, client, who, script, at=1) -> None:
        super().__init__(script)
        self.client, self.who, self.at = client, who, at

    async def complete(self, request):
        if self.calls + 1 == self.at:
            await _delete_all(self.client, self.who)
        return await super().complete(request)


async def test_delete_all_during_a_summary_counts_minutes_and_tokens(client, ana, llm, monkeypatch):
    await _uploaded(client, ana)
    assert await _work()
    deleting = DeletingLLM(client, ana, [json.dumps(output())])
    monkeypatch.setattr(handlers, "generation_llm", lambda: deleting)
    assert await _work()
    assert await _contents() == EMPTY and _stored(ana) == []
    [usage] = await _all(AiUsage)
    assert (usage.status, usage.minutes, usage.input_tokens) == ("settled", 50, 10)
    assert usage.ref_id is None


@pytest.mark.parametrize("at", [1, 2])
async def test_delete_all_during_a_generation_or_its_repair_counts_the_tokens(
    client, ana, llm, monkeypatch, at
):
    await _generate(client, ana)
    script = [json.dumps(DOCUMENT)] if at == 1 else ["{", json.dumps(DOCUMENT)]
    deleting = DeletingLLM(client, ana, script, at)
    monkeypatch.setattr(handlers, "generation_llm", lambda: deleting)
    assert await _work()
    assert deleting.calls == at and await _contents() == EMPTY
    usages = await _all(AiUsage)
    assert len(usages) == at
    assert {(u.status, u.input_tokens, u.ref_id) for u in usages} == {("failed", 10, None)}


async def test_worker_that_dies_after_delete_all_does_not_strand_the_reservation(client, ana, llm):
    await _generate(client, ana)
    await _exec(update(Job).values(status="running"), update(AiGeneration).values(status="running"))
    await _delete_all(client, ana)
    assert [u.status for u in await _all(AiUsage)] == ["reserved"]
    await _exec(update(Job).values(status="failed"))
    await _maintain(datetime.now(UTC) + timedelta(minutes=16))
    assert [u.status for u in await _all(AiUsage)] == ["released"]


async def test_delete_all_during_a_tutor_answer_is_404_and_counts_the_tokens(app, client, ana, llm):
    deleting = DeletingLLM(client, ana, [LLMResult("Oi", 10, 5, "fake-model", "end_turn")])
    app.dependency_overrides[get_llm] = lambda: deleting
    r = await client.post("/ai/conversations", json={}, headers=auth(ana))
    path = f"/ai/conversations/{r.json()['id']}/messages"
    r = await client.post(path, json={"text": SECRET, "mode": "free"}, headers=auth(ana))
    assert r.status_code == 404
    assert await _contents() == EMPTY
    [usage] = await _all(AiUsage)
    assert (usage.status, usage.input_tokens, usage.ref_id) == ("settled", 10, None)


async def test_delete_all_waits_for_an_upload_in_flight_and_removes_it(
    client, ana, llm, monkeypatch
):
    """O envio segura a gravação enquanto grava os bytes: a exclusão espera e leva tudo."""
    rid = await _create(client, ana)
    writing, go = asyncio.Event(), asyncio.Event()
    original = type(get_storage()).put

    async def slow(self, key, data):
        await original(self, key, data)
        writing.set()
        await go.wait()

    monkeypatch.setattr(type(get_storage()), "put", slow)
    async with asyncio.timeout(30):
        upload = asyncio.create_task(_upload(client, ana, rid, M4A))
        await writing.wait()
        wipe = asyncio.create_task(client.delete("/ai/data", headers=auth(ana)))
        try:
            await _wait_for_a_blocked_query(wipe)
        finally:
            go.set()  # senão o envio ficaria preso com a transação aberta
            sent, wiped = await asyncio.gather(upload, wipe)
    assert (sent.status_code, wiped.status_code) == (202, 204)
    assert await _contents() == EMPTY and await _count(File) == 0 and _stored(ana) == []
    assert [job.status for job in await _all(Job)] == ["cancelled"]
    assert [(u.status, u.ref_id) for u in await _all(AiUsage)] == [("released", None)]


async def _wait_for_a_blocked_query(task: asyncio.Task) -> None:
    blocked = (
        "SELECT count(*) FROM pg_stat_activity "
        "WHERE datname = current_database() AND wait_event_type = 'Lock'"
    )
    while True:
        async with engine.connect() as conn:
            if (await conn.exec_driver_sql(blocked)).scalar():
                return
        assert not task.done(), "terminou sem esperar"
        await asyncio.sleep(0.02)


async def test_concurrent_saves_and_deletes_never_deadlock_or_dangle(client, ana, llm):
    for _ in range(3):
        ids = await _populate(client, ana, llm)
        generated = await _generated(client, ana, llm)
        saves = [
            f"/ai/generations/{generated}/save",
            f"/recordings/{ids['recording']}/save",
        ]
        body = {"subject_id": ana["subject_id"], "parts": ["summary"]}
        async with asyncio.timeout(30):
            results = await asyncio.gather(
                client.post(saves[0], json=body, headers=auth(ana)),
                client.delete("/ai/data", headers=auth(ana)),
                client.delete(f"/ai/conversations/{ids['conversation']}", headers=auth(ana)),
                client.delete(f"/recordings/{ids['recording']}", headers=auth(ana)),
                client.post(saves[1], json=body, headers=auth(ana)),
                client.delete("/ai/data", headers=auth(ana)),
            )
        assert all(r.status_code < 500 for r in results), [r.text for r in results]
        assert await _contents() == EMPTY and await _count(File) == 0 and _stored(ana) == []


# --- matriz de rotas -----------------------------------------------------------------------


async def _resources(who) -> dict[str, UUID]:
    """Um recurso de `who` para cada parâmetro de caminho da matriz."""
    ids = {
        name: uuid4()
        for name in ("conversation_id", "ai_message_id", "generation_id", "recording_id")
    }
    user = {"user_id": UUID(who["id"])}
    mine = user | {"subject_id": UUID(who["subject_id"])}
    now = datetime.now(UTC)
    async with SessionLocal() as s:
        s.add(AiConversation(id=ids["conversation_id"], title="Dúvida", **user))
        await s.flush()
        s.add_all(
            [
                AiMessage(
                    id=ids["ai_message_id"],
                    conversation_id=ids["conversation_id"],
                    role="assistant",
                    content="Resposta",
                    **user,
                ),
                AiGeneration(
                    id=ids["generation_id"],
                    kind="summary",
                    params={},
                    source={},
                    status="ready",
                    result=DOCUMENT,
                    expires_at=now + timedelta(days=30),
                    **mine,
                ),
                Recording(
                    id=ids["recording_id"],
                    title="Aula",
                    status="created",
                    consent_at=now,
                    consent_version="2026-12",
                    retention_days=30,
                    language="pt",
                    **mine,
                ),
            ]
        )
        await s.commit()
    return ids


@pytest.mark.parametrize("route", AI_ROUTES, ids=route_id)
async def test_every_ai_route_vs_actors(app, client, route, monkeypatch):
    monkeypatch.setattr(registry, "find_spec", lambda name: None)  # sem transcritor, sem chave
    ana, bia = await _consented(client, "ana"), await _consented(client, "bia")
    ids = await _resources(ana)
    target = ids.get(route.param)

    async def call(who, target=target):
        reset_all()
        kwargs = {"json": route.body} if route.body is not None else {}
        if route.path.endswith("/audio"):
            kwargs = {"files": {"file": ("a.m4a", M4A)}, "data": {"duration_ms": "60000"}}
        headers = auth(who) if who else {}
        return await client.request(route.method, route.url(target), headers=headers, **kwargs)

    assert (await call(None)).status_code == 401

    # Sem consentimento: recusa antes do 503 e do 404, e as isentas funcionam.
    await _exec(update(AiConsent).values(revoked_at=datetime.now(UTC)))
    for who in (ana, bia) if route.needs_consent else (bia,):
        r = await call(who)
        if route.needs_consent:
            assert (r.status_code, r.json()) == (403, {"detail": {"code": "consent_required"}})
        else:
            assert r.status_code in (200, 204), r.text
    await _exec(update(AiConsent).values(revoked_at=None))

    if route.provider is not None:
        r = await call(ana)
        assert r.status_code == 503 and isinstance(r.json()["detail"], str)
        app.dependency_overrides[PROVIDERS[route.provider]] = lambda: FakeLLM([])

    if route.actor == "owner":
        foreign, missing = await call(bia), await call(bia, uuid4())
        assert foreign.status_code == missing.status_code == 404
        assert foreign.content == missing.content
        assert foreign.json() == {"detail": route.not_found}

    # Nada do que os outros tentaram mexeu nos recursos dela.
    assert await _count(AiMessage) == await _count(AiGeneration) == await _count(Recording) == 1
    assert await _count(AiUsage) == await _count(File) == await _count(Job) == 0


def test_matrix_consent_exceptions_are_exactly_the_agreed_ones():
    assert {route_id(route) for route in AI_ROUTES if not route.needs_consent} == {
        "GET /ai/usage",
        "GET /ai/consent",
        "PUT /ai/consent",
        "DELETE /ai/consent",
        "GET /ai/preferences",
        "PUT /ai/preferences",
        "DELETE /ai/preferences",
        "DELETE /ai/data",
    }


def _registered(app) -> set[tuple[str, str]]:
    """Todas as rotas de IA do app, inclusive as escondidas do OpenAPI."""
    return {
        (method, route.path)
        for route in iter_route_contexts(app.routes)
        if route.path and route.path.split("/")[1] in ("ai", "recordings")
        for method in (route.methods or {"WEBSOCKET"}) - {"HEAD"}
    }


def test_route_matrix_is_complete(app):
    listed = [(route.method, route.path) for route in AI_ROUTES]
    assert len(listed) == len(set(listed))
    registered = _registered(app)
    assert registered - set(listed) == set(), "rota fora da matriz `tests/ai_routes.py`"
    assert set(listed) - registered == set(), "a matriz lista rota que não existe mais"


def test_completeness_check_sees_hidden_and_new_routes(app):
    @app.get("/recordings/nova", include_in_schema=False)
    async def _new():
        return None

    assert ("GET", "/recordings/nova") in _registered(app)
