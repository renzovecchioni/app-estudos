"""Transcrição local: adaptador do faster-whisper, trabalho `ai.transcribe`, rota e manutenção.

O `faster-whisper` não é instalado no ambiente de teste: o adaptador é testado com um pacote falso
e o trabalho, com `FakeTranscriber`. Só `test_real_model...` usa o modelo, quando o ambiente dá.
"""

import asyncio
import base64
import math
import os
import sys
import threading
from datetime import UTC, datetime, timedelta
from fractions import Fraction
from importlib.util import find_spec
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from estudos.core.config import get_settings
from estudos.core.db import SessionLocal
from estudos.core.jobs import Job
from estudos.core.storage import get_storage
from estudos.modules.ai import handlers, quota, transcription
from estudos.modules.ai.models import AiConsent, AiUsage, Recording, RecordingSegment
from estudos.modules.ai.providers import registry, whisper
from estudos.modules.ai.providers.base import (
    AudioTooLong,
    ProviderError,
    ProviderUnavailable,
    TranscriptResult,
    TranscriptSegment,
)
from estudos.modules.ai.providers.whisper import FasterWhisperTranscriber
from estudos.modules.files.models import File
from estudos.worker import run_once
from tests.ai_fakes import FakeTranscriber
from tests.conftest import auth
from tests.test_recordings import (
    M4A,
    MINUTE,
    _all,
    _consented,
    _count,
    _create,
    _delete,
    _exec,
    _get,
    _row,
    _stored,
    _uploaded,
)


def seg(start, end, text="Trecho", logprob=-0.1, no_speech=0.0) -> TranscriptSegment:
    return TranscriptSegment(start, end, text, avg_logprob=logprob, no_speech_prob=no_speech)


def result_of(minutes: float, *segments) -> TranscriptResult:
    return TranscriptResult(
        list(segments) or [seg(0, 1000)], duration_ms=round(minutes * MINUTE), language="pt"
    )


@pytest.fixture
async def ana(client, fake_transcriber):
    return await _consented(client)


@pytest.fixture
def fake(fake_transcriber, monkeypatch):
    """O mesmo transcritor falso na rota e no worker; por padrão, os 50 minutos declarados."""
    fake_transcriber.result = result_of(50)
    monkeypatch.setattr(handlers, "transcription_provider", lambda: fake_transcriber)
    return fake_transcriber


async def _work(hours: int = 0) -> bool:
    """Um trabalho da fila; `hours` adianta o relógio para passar da espera entre tentativas."""
    return await run_once(SessionLocal, "w1", datetime.now(UTC) + timedelta(hours=hours))


async def _segments() -> list[RecordingSegment]:
    async with SessionLocal() as s:
        return list(await s.scalars(select(RecordingSegment).order_by(RecordingSegment.idx)))


async def _maintain() -> None:
    async with SessionLocal() as s:
        await handlers.run_maintenance(s, get_storage(), datetime.now(UTC))


async def _jobs(kind: str) -> list[Job]:
    return [job for job in await _all(Job) if job.kind == kind]


async def _usage(client, who) -> dict:
    return (await client.get("/ai/usage", headers=auth(who))).json()


async def _assert_failed(client, who, rid, code: str) -> None:
    """Falhou com o código, sem trecho gravado, sem resumo na fila e com o áudio mantido."""
    out = await _get(client, who, rid)
    assert (out["status"], out["error_code"]) == ("failed", code)
    assert await _segments() == [] and await _jobs("ai.summarize") == []
    assert (await _row(rid)).audio_file_id is not None


# --- trecho e confiança --------------------------------------------------------------------


@pytest.mark.parametrize(
    ("logprob", "no_speech", "confidence", "low"),
    [
        (0.0, 0.0, 1.0, False),
        (-1.0, 0.6, math.exp(-1), False),  # os limiares são exclusivos
        (-1.01, 0.0, math.exp(-1.01), True),
        (-0.1, 0.61, math.exp(-0.1), True),
        (900.0, 0.0, 1.0, False),
        (-math.inf, 0.0, 0.0, True),
        (math.nan, 0.0, None, True),
        (None, None, None, False),
    ],
)
def test_segments_from_computes_confidence_and_flag(logprob, no_speech, confidence, low):
    [row] = transcription.segments_from(
        result_of(1, seg(0, 9, logprob=logprob, no_speech=no_speech)),
        low_logprob=-1.0,
        high_no_speech=0.6,
    )
    assert row.confidence == (None if confidence is None else pytest.approx(confidence))
    assert row.low_confidence is low


def test_segments_from_drops_blank_text_and_unstorable_characters():
    rows = transcription.segments_from(
        result_of(1, seg(0, 5, "  "), seg(5, 9, " a\x00b\ud83d "), seg(9, 12, "<b>c</b>")),
        low_logprob=-1.0,
        high_no_speech=0.6,
    )
    assert [(r.idx, r.start_ms, r.text) for r in rows] == [(0, 5, "ab"), (1, 9, "<b>c</b>")]


# --- trabalho ------------------------------------------------------------------------------


async def test_handler_stores_segments_with_confidence_and_low_flag(client, ana, fake, monkeypatch):
    monkeypatch.setattr(get_settings(), "ai_low_logprob", -0.5)  # os limiares vêm do config
    monkeypatch.setattr(get_settings(), "ai_high_no_speech", 0.3)
    fake.result = result_of(
        50,
        seg(0, 1000, "A força é massa vezes aceleração.", -0.2, 0.1),
        seg(1000, 2000, "Baixa", -0.6, 0.1),
        seg(2000, 3000, "Ruído", -0.2, 0.4),
    )
    rid = await _uploaded(client, ana)
    assert await _work()
    rows = await _segments()
    assert [(r.idx, r.start_ms, r.end_ms, r.low_confidence) for r in rows] == [
        (0, 0, 1000, False),
        (1, 1000, 2000, True),
        (2, 2000, 3000, True),
    ]
    assert rows[0].text == "A força é massa vezes aceleração."
    assert rows[0].confidence == pytest.approx(math.exp(-0.2))
    assert {str(r.recording_id) for r in rows} == {rid}
    assert fake.requests == [(M4A, "pt")]


async def test_status_goes_queued_transcribing_summarizing_and_enqueues_summary_job(
    client, ana, fake, monkeypatch
):
    seen = []

    class Probe(FakeTranscriber):
        async def transcribe(self, audio, *, language, limit_ms=None):
            seen.append((await _all(Recording))[0].status)
            return await super().transcribe(audio, language=language, limit_ms=limit_ms)

    probe = Probe(result_of(50))
    monkeypatch.setattr(handlers, "transcription_provider", lambda: probe)
    rid = await _uploaded(client, ana)
    assert (await _get(client, ana, rid))["status"] == "queued"
    await _work()
    assert seen == ["transcribing"]
    assert (await _get(client, ana, rid))["status"] == "summarizing"
    [summary] = await _jobs("ai.summarize")
    assert (summary.status, summary.payload) == ("queued", {"recording_id": rid})
    assert str(summary.user_id) == ana["id"]
    assert [job.status for job in await _jobs("ai.transcribe")] == ["done"]


async def test_actual_duration_settles_minutes_and_may_exceed_declared_without_negative_quota(
    client, ana, fake, monkeypatch
):
    monkeypatch.setattr(get_settings(), "ai_monthly_recording_minutes", 50)
    fake.result = result_of(52.5)  # dentro da tolerância de 10% + 1 min
    rid = await _uploaded(client, ana)
    await _work()
    [usage] = await _all(AiUsage)
    # Continua aberta: o resumo acerta os tokens na mesma entrada.
    assert (usage.status, usage.minutes, usage.est_minutes) == ("reserved", 53, 50)
    assert (usage.model, usage.input_tokens, usage.output_tokens) == ("fake", 0, 0)
    assert (await _row(rid)).usage_id == usage.id
    meter = (await _usage(client, ana))["monthly_recording_minutes"]
    assert (meter["used"], meter["limit"]) == (53, 50)
    # O próximo envio é recusado, sem conta negativa.
    other = await _create(client, ana)
    r = await client.post(
        f"/recordings/{other}/audio",
        files={"file": ("a.m4a", M4A, "audio/mp4")},
        data={"duration_ms": "1000"},
        headers=auth(ana),
    )
    assert r.status_code == 429


@pytest.mark.parametrize(
    ("declared", "real", "fits"),
    [
        (50, 56, True),
        (50, 56.01, False),
        (1, 600, False),
        (120, 121, True),  # a folga do teto absoluto: o app para sozinho aos 120
        (120, 121.01, False),
        (115, 121.01, False),  # caberia em 115 x 1,1 + 1, mas vale o menor dos dois tetos
    ],
)
async def test_real_duration_far_above_declared_fails_without_transcribing(
    client, ana, fake, declared, real, fits
):
    fake.result = result_of(real)
    rid = await _uploaded(client, ana, duration_ms=declared * MINUTE)
    await _work()
    if fits:
        assert fake.calls == 1 and (await _row(rid)).status == "summarizing"
        return
    assert fake.calls == 0
    await _assert_failed(client, ana, rid, "duration_mismatch")
    [usage] = await _all(AiUsage)
    assert (usage.status, usage.minutes, usage.input_tokens) == ("settled", declared, 0)
    used = await _usage(client, ana)
    assert used["monthly_recording_minutes"]["used"] == declared
    assert used["monthly_tokens"]["used"] == 0  # os tokens do resumo voltam
    assert await _work(1) is False  # não há nova tentativa


async def test_unknown_duration_fails_without_transcribing(client, ana, fake):
    fake.probe = None
    rid = await _uploaded(client, ana)
    await _work()
    assert fake.calls == 0
    await _assert_failed(client, ana, rid, "duration_unknown")
    # Falha da preparação: nada foi transcrito, então tudo volta.
    assert [(u.status, u.minutes) for u in await _all(AiUsage)] == [("released", 0)]
    assert await _work(1) is False


async def test_limit_still_holds_while_transcribing(client, ana, fake):
    fake.probe = 50 * MINUTE
    fake.result = result_of(50, seg(0, 9), seg(55 * MINUTE, 57 * MINUTE))
    rid = await _uploaded(client, ana)
    await _work()
    assert fake.calls == 1 and fake.limits == [56 * MINUTE]
    await _assert_failed(client, ana, rid, "duration_mismatch")


async def test_false_container_duration_is_still_capped(client, ana, fake):
    """O container diz 50 minutos, mas o áudio decodificado tem 300."""
    fake.probe, fake.result = 50 * MINUTE, result_of(300)
    rid = await _uploaded(client, ana)
    await _work()
    await _assert_failed(client, ana, rid, "duration_mismatch")


async def test_handler_is_idempotent_on_retry(client, ana, fake):
    rid = await _uploaded(client, ana)
    # Uma execução anterior morreu com o estado `transcribing` e trechos antigos.
    async with SessionLocal() as s:
        for idx in range(3):
            s.add(
                RecordingSegment(
                    recording_id=UUID(rid), idx=idx, start_ms=0, end_ms=1, text="velho"
                )
            )
        await s.commit()
    await _exec(update(Recording).values(status="transcribing"))
    await _work()
    assert [r.text for r in await _segments()] == ["Trecho"]

    # Morreu depois de confirmar: a fila entrega de novo, e nada se repete.
    await _exec(update(Job).where(Job.kind == "ai.transcribe").values(status="queued"))
    await _exec(update(Job).where(Job.kind == "ai.summarize").values(status="done"))
    assert await _work()
    assert fake.calls == 1 and len(await _segments()) == 1
    assert len(await _jobs("ai.summarize")) == 1
    assert [(u.status, u.minutes) for u in await _all(AiUsage)] == [("reserved", 50)]


async def test_finds_the_reservation_before_the_upload_records_it(client, ana, fake):
    rid = await _uploaded(client, ana)
    await _exec(update(Recording).values(usage_id=None))
    await _work()
    [usage] = await _all(AiUsage)
    assert usage.minutes == 50 and (await _row(rid)).usage_id == usage.id


@pytest.mark.parametrize("missing", ["bytes", "file"])
async def test_missing_audio_in_storage_fails_with_error_code_and_releases(
    client, ana, fake, missing
):
    rid = await _uploaded(client, ana)
    if missing == "bytes":
        for path in _stored(ana):
            path.unlink()
    else:
        await _exec(update(Recording).values(audio_file_id=None))
    await _work()
    out = await _get(client, ana, rid)
    assert (out["status"], out["error_code"]) == ("failed", "audio_missing")
    assert fake.calls == 0
    assert [(u.status, u.minutes) for u in await _all(AiUsage)] == [("released", 0)]
    assert await _work(1) is False


@pytest.mark.parametrize("outcome", ["ok", "error", "too_long"])
async def test_recording_deleted_while_job_runs_discards_result_and_removes_nothing_else(
    client, ana, fake, monkeypatch, outcome
):
    kept = await _uploaded(client, ana)
    await _work()
    rid = await _uploaded(client, ana)

    class Deleting(FakeTranscriber):
        async def transcribe(self, audio, *, language, limit_ms=None):
            assert (await _delete(client, ana, rid)).status_code == 204
            return await super().transcribe(audio, language=language, limit_ms=limit_ms)

    results = {"ok": result_of(48), "error": RuntimeError("x"), "too_long": AudioTooLong()}
    deleting = Deleting(results[outcome])
    monkeypatch.setattr(handlers, "transcription_provider", lambda: deleting)
    # O resumo da primeira fica de fora: o handler dele é da próxima tarefa.
    await _exec(update(Job).where(Job.kind == "ai.summarize").values(status="done"))
    await _work()

    assert deleting.calls == 1
    assert [str(row.id) for row in await _all(Recording)] == [kept]
    assert {str(r.recording_id) for r in await _segments()} == {kept}
    assert len(await _jobs("ai.summarize")) == 1
    assert await _count(File) == len(_stored(ana)) == 1
    first, second = await _all(AiUsage)
    assert (first.status, first.minutes, str(first.ref_id)) == ("reserved", 50, kept)
    expected = {"ok": ("settled", 48), "error": ("released", 0), "too_long": ("settled", 50)}
    assert (second.status, second.minutes) == expected[outcome] and second.ref_id is None
    assert await _work(1) is False


async def test_transcriber_error_retries_then_marks_failed_with_audio_kept_for_retry(
    client, ana, fake, caplog
):
    fake.result = RuntimeError("conteúdo secreto da aula")
    rid = await _uploaded(client, ana)
    for attempt in (1, 2):
        await _work(attempt)
        [job] = await _all(Job)
        assert (job.status, job.attempts, job.last_error) == ("queued", attempt, "RuntimeError")
        assert (await _get(client, ana, rid))["status"] == "transcribing"
        assert [u.status for u in await _all(AiUsage)] == ["reserved"]
        await _maintain()  # o trabalho ainda está vivo: nada muda
    await _work(3)
    await _assert_failed(client, ana, rid, "transcription_error")
    assert fake.calls == 3 and len(_stored(ana)) == 1
    assert [(u.status, u.minutes) for u in await _all(AiUsage)] == [("released", 0)]
    assert await _work(9) is False
    assert "secreto" not in caplog.text


async def test_error_then_success_charges_once(client, ana, fake):
    fake.result = ProviderError()
    rid = await _uploaded(client, ana)
    await _work()
    fake.result = result_of(50)
    await _work(1)
    assert (await _row(rid)).status == "summarizing" and len(await _segments()) == 1
    assert [(u.status, u.minutes) for u in await _all(AiUsage)] == [("reserved", 50)]


async def test_worker_without_the_package_fails_as_unavailable(client, ana, monkeypatch):
    monkeypatch.setattr(registry, "find_spec", lambda name: None)
    rid = await _uploaded(client, ana)
    for hours in (0, 1, 2):
        await _work(hours)
    await _assert_failed(client, ana, rid, "unavailable")
    assert [u.status for u in await _all(AiUsage)] == ["released"]


async def test_no_speech_stores_nothing_and_keeps_the_minutes_spent(client, ana, fake):
    fake.result = result_of(50, seg(0, 9, "  "))
    rid = await _uploaded(client, ana)
    await _work()
    await _assert_failed(client, ana, rid, "no_speech")
    # A transcrição rodou inteira: os minutos contam, e os tokens do resumo voltam.
    assert [(u.status, u.minutes) for u in await _all(AiUsage)] == [("settled", 50)]
    assert (await _usage(client, ana))["monthly_tokens"]["used"] == 0


async def _hang(*args, **kwargs):
    await asyncio.sleep(60)


async def test_timeout_during_transcription_charges_probed_minutes(client, ana, fake, monkeypatch):
    monkeypatch.setattr(get_settings(), "ai_monthly_recording_minutes", 50)
    fake.probe = round(52.5 * MINUTE)  # a medida, e não os 50 declarados
    monkeypatch.setattr(fake, "transcribe", _hang)
    monkeypatch.setattr(transcription, "TIMEOUT_BASE_SECONDS", 0.05)
    monkeypatch.setattr(transcription, "TIMEOUT_PER_AUDIO_SECOND", 0)
    rid = await _uploaded(client, ana)
    async with asyncio.timeout(10):
        await _work()
    await _assert_failed(client, ana, rid, "timeout")
    assert len(_stored(ana)) == 1
    [usage] = await _all(AiUsage)
    assert (usage.status, usage.minutes, usage.model) == ("settled", 53, "fake")
    used = await _usage(client, ana)
    assert used["monthly_tokens"]["used"] == 0  # o resumo não rodou
    meter = used["monthly_recording_minutes"]
    assert (meter["used"], meter["limit"]) == (53, 50)
    assert await _work(1) is False


@pytest.mark.parametrize("where", ["storage", "probe"])
async def test_timeout_during_preparation_still_refunds_everything(
    client, ana, fake, monkeypatch, where
):
    rid = await _uploaded(client, ana)
    if where == "storage":
        monkeypatch.setattr(type(get_storage()), "get", _hang)
    else:
        monkeypatch.setattr(fake, "probe_duration_ms", _hang)
    monkeypatch.setattr(transcription, "PREPARE_TIMEOUT_SECONDS", 0.05)
    async with asyncio.timeout(10):
        await _work()
    await _assert_failed(client, ana, rid, "timeout")
    assert fake.calls == 0 and len(_stored(ana)) == 1
    assert [(u.status, u.minutes) for u in await _all(AiUsage)] == [("released", 0)]
    assert (await _usage(client, ana))["monthly_recording_minutes"]["used"] == 0
    assert await _work(1) is False


def test_timeout_grows_with_the_audio_and_fits_the_reservation():
    limit = transcription.timeout_seconds(120 * MINUTE)
    assert 120 * 60 < limit < quota.RECORDING_RESERVATION_TTL.total_seconds()
    assert transcription.timeout_seconds(MINUTE) < limit


async def test_no_connection_is_held_while_transcribing(client, ana, monkeypatch):
    small = create_async_engine(
        get_settings().database_url, pool_size=1, max_overflow=0, pool_timeout=5
    )
    held = []

    class Probe(FakeTranscriber):
        async def probe_duration_ms(self, audio):
            held.append(small.pool.checkedout())
            return await super().probe_duration_ms(audio)

        async def transcribe(self, audio, *, language, limit_ms=None):
            held.append(small.pool.checkedout())
            return await super().transcribe(audio, language=language, limit_ms=limit_ms)

    probe = Probe(result_of(50))
    monkeypatch.setattr(handlers, "transcription_provider", lambda: probe)
    rid = await _uploaded(client, ana)
    try:
        await run_once(async_sessionmaker(small, expire_on_commit=False), "w1")
    finally:
        await small.dispose()
    assert held == [0, 0]
    assert (await _row(rid)).status == "summarizing"


async def test_audio_never_sent_to_llm(client, ana, fake, fake_llm, monkeypatch):
    def forbidden(*args, **kwargs):
        raise AssertionError("a transcrição não usa o LLM")

    monkeypatch.setattr(handlers, "generation_llm", forbidden)
    monkeypatch.setattr(handlers, "get_llm_provider", forbidden)
    rid = await _uploaded(client, ana)
    await _work()
    assert (await _row(rid)).status == "summarizing"
    assert fake_llm.calls == 0


async def test_revoked_consent_stops_the_transcription(client, ana, fake):
    rid = await _uploaded(client, ana)
    await _exec(update(AiConsent).values(revoked_at=datetime.now(UTC)))
    await _work()
    row = await _row(rid)
    assert (row.status, row.error_code, fake.calls) == ("failed", "consent_required", 0)
    assert [u.status for u in await _all(AiUsage)] == ["released"]


async def test_foreign_or_missing_recording_in_payload_fails_without_transcribing(
    client, ana, fake
):
    rid = await _uploaded(client, ana)
    bia = await _consented(client, "bia")
    await _exec(delete(Job))
    async with SessionLocal() as s:
        for recording_id in (rid, str(uuid4()), "x"):
            s.add(
                Job(
                    kind="ai.transcribe",
                    user_id=UUID(bia["id"]),
                    payload={"recording_id": recording_id},
                )
            )
        await s.commit()
    for _ in range(3):
        assert await _work(1)
    assert {(job.status, job.attempts) for job in await _all(Job)} == {("failed", 1)}
    assert fake.calls == 0 and (await _row(rid)).status == "queued"


# --- manutenção ----------------------------------------------------------------------------


@pytest.mark.parametrize("status", ["queued", "transcribing", "summarizing"])
async def test_maintenance_closes_recordings_whose_job_was_lost(client, ana, fake, status):
    alive = await _uploaded(client, ana)
    lost = await _uploaded(client, ana)
    minutes = 50 if status == "summarizing" else 0
    await _exec(
        update(Recording).values(status=status),
        update(AiUsage).values(minutes=minutes),
        update(Job)
        .where(Job.payload["recording_id"].astext == lost)
        .values(status="failed", last_error="WorkerLost"),
    )
    for live in ("queued", "running"):
        await _exec(
            update(Job)
            .where(Job.payload["recording_id"].astext == alive)
            .values(status=live, kind="ai.summarize" if minutes else "ai.transcribe")
        )
        await _maintain()
        assert (await _row(alive)).status == status
    out = await _get(client, ana, lost)
    assert (out["status"], out["error_code"]) == ("failed", "job_lost")
    assert (await _row(lost)).audio_file_id is not None
    first, second = await _all(AiUsage)
    assert first.status == "reserved"
    # O que já foi transcrito continua contando.
    assert (second.status, second.minutes) == (("settled", 50) if minutes else ("released", 0))


async def test_maintenance_ignores_recordings_that_never_had_or_no_longer_need_a_job(client, ana):
    ids = [await _create(client, ana) for _ in range(3)]
    for rid, status in zip(ids, ("created", "ready", "failed"), strict=True):
        await _exec(update(Recording).where(Recording.id == UUID(rid)).values(status=status))
    await _maintain()
    assert [(await _row(rid)).status for rid in ids] == ["created", "ready", "failed"]


@pytest.mark.parametrize("minutes", [0, 50])
async def test_maintenance_closes_the_charge_left_by_a_deleted_recording(client, ana, minutes):
    """A gravação foi apagada com o trabalho rodando, e o worker morreu sem acertar a cota."""
    rid = await _uploaded(client, ana)
    await _exec(update(Job).values(status="running"), update(AiUsage).values(minutes=minutes))
    assert (await _delete(client, ana, rid)).status_code == 204
    await _maintain()
    assert [u.status for u in await _all(AiUsage)] == ["reserved"]  # ainda roda
    await _exec(update(Job).values(status="failed"))
    await _maintain()
    assert [u.status for u in await _all(AiUsage)] == ["settled" if minutes else "released"]


# --- rota ----------------------------------------------------------------------------------


async def _transcript(client, who, rid, **params):
    return await client.get(f"/recordings/{rid}/transcript", params=params, headers=auth(who))


async def test_transcript_route_is_owner_only_404_otherwise(client, ana, fake):
    fake.result = result_of(50, seg(0, 9, "<i>Oi</i>", -2.0))
    rid = await _uploaded(client, ana)
    await _work()
    r = await _transcript(client, ana, rid)
    assert r.status_code == 200, r.text
    [item] = r.json()["items"]
    assert item.pop("confidence") == pytest.approx(math.exp(-2), abs=1e-6)
    assert item == {
        "idx": 0,
        "start_ms": 0,
        "end_ms": 9,
        "text": "<i>Oi</i>",
        "low_confidence": True,
    }
    assert r.json()["next_cursor"] is None

    bia = await _consented(client, "bia")
    foreign, missing = await _transcript(client, bia, rid), await _transcript(client, bia, uuid4())
    assert foreign.status_code == missing.status_code == 404
    assert foreign.json() == missing.json() == {"detail": "Gravação não encontrada"}
    await client.delete("/ai/consent", headers=auth(ana))
    r = await _transcript(client, ana, rid)
    assert (r.status_code, r.json()["detail"]) == (403, {"code": "consent_required"})


async def test_transcript_only_answers_from_transcribing_on(client, ana):
    rid = await _create(client, ana)
    for status, code in [
        ("created", 409),
        ("queued", 409),
        ("transcribing", 200),
        ("summarizing", 200),
        ("ready", 200),
        ("failed", 200),
    ]:
        await _exec(update(Recording).values(status=status))
        r = await _transcript(client, ana, rid)
        assert r.status_code == code, status
        if code == 200:
            assert r.json() == {"items": [], "next_cursor": None}


async def test_transcript_is_paginated_in_order(client, ana, fake):
    count = 2 * transcription.TRANSCRIPT_PAGE_SIZE + 1
    fake.result = result_of(50, *(seg(i, i + 1, f"t{i}") for i in range(count)))
    rid = await _uploaded(client, ana)
    await _work()
    seen, cursor, pages = [], None, 0
    while pages == 0 or cursor:
        body = (
            await _transcript(client, ana, rid, **({"cursor": cursor} if cursor else {}))
        ).json()
        seen += [item["idx"] for item in body["items"]]
        cursor, pages = body["next_cursor"], pages + 1
    assert seen == list(range(count)) and pages == 3


@pytest.mark.parametrize("raw", ["", "abc", "-1", "9" * 30, "1.5", "²"])
async def test_transcript_bad_cursor_is_422(client, ana, raw):
    rid = await _create(client, ana)
    await _exec(update(Recording).values(status="ready"))
    cursor = base64.urlsafe_b64encode(raw.encode()).decode().rstrip("=")
    for value in (cursor or "=", "ção", "%%%"):
        assert (await _transcript(client, ana, rid, cursor=value)).status_code == 422


# --- adaptador do faster-whisper -----------------------------------------------------------


class FakeEngine:
    """O pacote `faster_whisper` de mentira: conta as cargas e produz os trechos um a um."""

    def __init__(self, duration: float | None = 60.0, segments=()) -> None:
        self.loads: list[tuple] = []
        self.calls: list[dict] = []
        self.produced = 0
        self.duration, self.segments = duration, list(segments)
        engine = self

        class WhisperModel:
            def __init__(self, name, **kwargs) -> None:
                engine.loads.append((name, kwargs))

            def transcribe(self, audio, **kwargs):
                engine.calls.append({"audio": audio.read(), **kwargs})

                def lazy():
                    for segment in engine.segments:
                        engine.produced += 1
                        yield segment() if callable(segment) else segment

                return lazy(), SimpleNamespace(duration=engine.duration, language="pt")

        self.WhisperModel = WhisperModel


def raw(start, end, text=" Oi ", avg_logprob=-0.2, no_speech_prob=0.1):
    return SimpleNamespace(
        start=start, end=end, text=text, avg_logprob=avg_logprob, no_speech_prob=no_speech_prob
    )


@pytest.fixture
def engine(monkeypatch):
    fake_engine = FakeEngine(segments=[raw(0.0, 1.5), raw(1.5, 2.0)])
    monkeypatch.setattr(whisper, "_load_engine", lambda: fake_engine)
    whisper.reset_models()
    yield fake_engine
    whisper.reset_models()


def _adapter(**kwargs) -> FasterWhisperTranscriber:
    base = {
        "model_name": "small",
        "device": "cpu",
        "compute_type": "int8",
        "model_dir": "/modelos",
    }
    return FasterWhisperTranscriber(**(base | kwargs))


async def test_model_is_loaded_once_per_process(engine):
    adapters = [_adapter() for _ in range(4)]  # o registro cria um adaptador por chamada
    assert engine.loads == []  # nada é carregado antes do primeiro uso
    await asyncio.gather(*(a.transcribe(b"x", language="pt") for a in adapters))
    assert engine.loads == [
        ("small", {"device": "cpu", "compute_type": "int8", "download_root": "/modelos"})
    ]


async def test_adapter_converts_segments(engine):
    out = await _adapter().transcribe(b"audio", language="pt")
    assert out.duration_ms == 60_000 and out.language == "pt"
    assert out.segments[0] == TranscriptSegment(0, 1500, " Oi ", -0.2, 0.1)
    assert engine.calls == [{"audio": b"audio", "language": "pt"}]


async def test_adapter_clamps_timestamps_to_the_audio(engine):
    engine.segments = [raw(59.0, 75.0)]  # o modelo pode marcar o fim além do áudio
    out = await _adapter().transcribe(b"x", language="pt", limit_ms=60_000)
    assert [(s.start_ms, s.end_ms) for s in out.segments] == [(59_000, 60_000)]


async def test_adapter_stops_at_the_limit(engine):
    with pytest.raises(AudioTooLong):
        await _adapter().transcribe(b"x", language="pt", limit_ms=59_999)
    assert engine.produced == 0  # a duração decodificada já bastou
    engine.duration = None
    engine.segments = [raw(0, 10), raw(10, 61), raw(61, 70)]
    with pytest.raises(AudioTooLong):
        await _adapter().transcribe(b"x", language="pt", limit_ms=60_000)
    assert engine.produced == 2  # o terceiro nem foi pedido


async def test_cancelled_transcription_stops_the_thread_at_the_next_segment(engine):
    started, go, stopped = threading.Event(), threading.Event(), threading.Event()

    def slow():
        started.set()
        go.wait(5)
        return raw(0, 1)

    def never():
        stopped.set()
        return raw(1, 2)

    engine.segments = [slow, never]
    task = asyncio.create_task(_adapter().transcribe(b"x", language="pt"))
    assert await asyncio.to_thread(started.wait, 5)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    go.set()
    assert not await asyncio.to_thread(stopped.wait, 0.2)
    assert engine.produced == 1


async def test_missing_package_is_unavailable(monkeypatch):
    monkeypatch.setitem(sys.modules, "faster_whisper", None)  # `import` levanta ImportError
    whisper.reset_models()
    with pytest.raises(ProviderUnavailable):
        await _adapter().transcribe(b"x", language="pt")


def pkt(pts=None, duration=None, time_base=Fraction(1, 1000)):
    return SimpleNamespace(pts=pts, duration=duration, time_base=time_base)


@pytest.mark.parametrize(
    ("duration", "expected"),
    [(90_500_000, 90_500), (None, None), (0, None), (-1, None), (999, None)],
)
def test_duration_from_container_info(duration, expected):
    assert whisper.duration_from_container_info(duration) == expected


@pytest.mark.parametrize(
    ("packets", "expected"),
    [
        ([], None),
        ([pkt()], None),  # o pacote vazio do fim do arquivo
        ([pkt(0, 20), pkt(20, 20), pkt()], 40),
        ([pkt(None, 20), pkt(None, 30)], 50),  # sem instante: soma das durações
        ([pkt(0), pkt(500), pkt(1500)], 1500),  # sem duração: distância entre os instantes
        ([pkt(9000, 20), pkt(9020, 20)], 40),  # não começa em zero
        ([pkt(0, 1), pkt(5000, 1)], 5001),  # durações falsas não escondem os instantes
        ([pkt(0, 1000), pkt(0, 1000)], 2000),  # instantes falsos não escondem as durações
        ([pkt(20, 20), pkt(0, 20)], 40),  # fora de ordem
        ([pkt(5)], None),
        ([pkt(0, -9), pkt(0, 0)], None),
        ([pkt(0, 10, None)], None),
        ([pkt(0, 48_000, Fraction(1, 48_000))], 1000),
    ],
)
def test_duration_from_packets(packets, expected):
    assert whisper.duration_from_packets(iter(packets), cap_ms=60_000) == expected


def test_duration_from_packets_stops_above_the_cap():
    read = []

    def endless():
        while True:
            read.append(1)
            yield pkt(None, 1000)

    assert whisper.duration_from_packets(endless(), cap_ms=5000) == 6000
    assert len(read) == 6


def _fake_av(monkeypatch, *, duration=None, packets=(), error=None):
    """Um `av` que só abre e lê pacotes: decodificar falharia por falta de atributo."""

    class Container:
        def __init__(self) -> None:
            self.duration = duration

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def demux(self, *, audio):
            assert audio == 0  # a faixa que o faster-whisper decodifica
            yield from packets
            if error:
                raise error

    def fake_open(file):
        assert file.read() == b"audio"
        return Container()

    monkeypatch.setitem(sys.modules, "av", SimpleNamespace(open=fake_open))


@pytest.mark.parametrize(
    ("duration", "packets", "expected"),
    [
        (None, [pkt(0, 1000), pkt(1000, 1000)], 2000),  # webm do navegador
        (1_000_000, [pkt(0, 9000)], 9000),  # o container mente: valem os pacotes
        (3_000_000, [], None),  # sem medida, a palavra do container não basta
        (60_000_000, [pkt(), pkt()], None),  # pacotes sem tempo
        (60_000_000, [pkt(0, 0.4)], None),  # a medida arredonda para zero
        (60_000_000, [pkt(0, 9000)], 9000),  # o container não aumenta uma medida aceitável
        (7_800_000_000, [pkt(0, 9000)], 130 * MINUTE),  # mas serve para recusar
        (7_800_000_000, [], 130 * MINUTE),
        (None, [], None),
        (None, [pkt(None, 200 * MINUTE)], 200 * MINUTE),
    ],
)
async def test_probe_measures_by_packets_without_decoding(monkeypatch, duration, packets, expected):
    _fake_av(monkeypatch, duration=duration, packets=packets)
    assert await _adapter().probe_duration_ms(b"audio") == expected


@pytest.mark.parametrize(
    ("duration", "packets", "expected"),
    [
        (None, [pkt(0, 5)], None),
        (2_000_000, [pkt(0, 5)], None),
        (60_000_000, [pkt(0, 110 * MINUTE)], None),  # parcial longa, erro, container curto
        (None, [pkt(0, 110 * MINUTE)], None),
        (7_800_000_000, [pkt(0, 5)], 130 * MINUTE),  # o container só serve para recusar
    ],
)
async def test_probe_with_broken_packets_never_accepts_the_container(
    monkeypatch, caplog, duration, packets, expected
):
    _fake_av(monkeypatch, duration=duration, packets=packets, error=ValueError("segredo"))
    assert await _adapter().probe_duration_ms(b"audio") == expected
    assert "segredo" not in caplog.text


async def test_broken_audio_with_a_short_header_is_never_transcribed(
    client, ana, fake, monkeypatch
):
    """Do arquivo forjado ao desfecho: o adaptador real mede e o modelo não chega a rodar."""
    packets = [pkt(0, 110 * MINUTE)]
    _fake_av(monkeypatch, duration=60_000_000, packets=packets, error=ValueError())
    monkeypatch.setattr(fake, "probe_duration_ms", lambda _: _adapter().probe_duration_ms(b"audio"))
    rid = await _uploaded(client, ana, duration_ms=MINUTE)
    await _work()
    assert fake.calls == 0
    await _assert_failed(client, ana, rid, "duration_unknown")


async def test_probe_of_an_unreadable_file_is_unknown(monkeypatch, caplog):
    def broken(file):
        raise ValueError("segredo")

    monkeypatch.setitem(sys.modules, "av", SimpleNamespace(open=broken))
    assert await _adapter().probe_duration_ms(b"x") is None
    assert "segredo" not in caplog.text


async def test_probe_without_the_package_is_unavailable_and_not_unknown(monkeypatch):
    """Falha do servidor não pode virar `duration_unknown`, que não tenta de novo."""
    monkeypatch.setitem(sys.modules, "av", None)
    with pytest.raises(ProviderUnavailable):
        await _adapter().probe_duration_ms(b"x")


@pytest.mark.skipif(
    find_spec("faster_whisper") is None or not os.environ.get("WHISPER_TEST_AUDIO"),
    reason="exige faster-whisper instalado e WHISPER_TEST_AUDIO com um áudio curto",
)
async def test_real_model_transcribes_a_short_audio():
    audio = await asyncio.to_thread(Path(os.environ["WHISPER_TEST_AUDIO"]).read_bytes)
    settings = get_settings()
    adapter = _adapter(
        model_name=settings.whisper_model,
        device=settings.whisper_device,
        compute_type=settings.whisper_compute_type,
        model_dir=settings.whisper_model_dir,
    )
    probed = await adapter.probe_duration_ms(audio)
    out = await adapter.transcribe(audio, language="pt")
    assert out.segments and out.duration_ms > 0
    assert probed is None or abs(probed - out.duration_ms) < 2000
