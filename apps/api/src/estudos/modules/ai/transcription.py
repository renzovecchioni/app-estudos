"""Transcrição de aula: o trabalho `ai.transcribe` (worker), a leitura dos trechos e a manutenção.

O trabalho segue sempre esta ordem:
1. marca `transcribing`, guarda qual é a reserva de cota e faz commit (`_begin`);
2. lê o áudio, confere a duração real e transcreve, sem transação nem conexão e com prazo máximo
   (`_transcribe`);
3. em uma transação nova grava trechos, estado, minutos e o trabalho do resumo (`_store`), ou a
   falha (`_fail`). O commit dela é do worker, que antes confere se o trabalho ainda é dele.

Reexecutar é seguro: só `queued` e `transcribing` são processadas, os trechos são trocados inteiros
e os minutos entram na mesma transação que muda o estado. Falha da gravação não é falha do
trabalho: a gravação vira `failed` com `error_code`, o áudio fica e o trabalho termina. Só o erro do
transcritor (ou do storage) volta para a fila, e nas esperas a gravação continua `transcribing`.

A gravação tem UMA reserva: aqui entram os minutos, com a entrada ainda aberta; o resumo a fecha
com os tokens. O áudio nunca sai do servidor e nenhum conteúdo vai para log.

Ordem das travas: gravação, trabalho novo, uso de IA.

Limite conhecido: uma thread não pode ser morta. Passado o prazo, a transcrição só para de fato no
próximo trecho; se travou dentro do modelo, a thread fica até o worker reiniciar.
"""

import asyncio
import logging
import math
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import ColumnElement, String, cast, delete, exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.config import get_settings
from estudos.core.jobs import Job, NonRetryable, enqueue
from estudos.core.pagination import decode_position, encode_position
from estudos.core.storage import Storage
from estudos.core.text import strip_unstorable
from estudos.modules.ai import consent, quota
from estudos.modules.ai.models import AiUsage, Recording, RecordingSegment
from estudos.modules.ai.providers.base import (
    AudioTooLong,
    ProviderUnavailable,
    Transcriber,
    TranscriptResult,
)
from estudos.modules.ai.recordings import (
    JOB_KIND,
    USAGE_REF,
    close_reservation,
    find_reservation,
    get_owned,
)
from estudos.modules.ai.schemas import MAX_DURATION_MS, SegmentOut, TranscriptPage
from estudos.modules.files.models import File
from estudos.modules.users.models import User

log = logging.getLogger(__name__)

SUMMARY_JOB_KIND = "ai.summarize"
TRANSCRIPT_PAGE_SIZE = 100

# Prazo da transcrição: base (inclui carregar o modelo, e baixá-lo no primeiro uso) mais o dobro da
# duração. O pior caso (121 min) dá cerca de 4h12, dentro das 6 h em que a reserva da gravação vale.
TIMEOUT_BASE_SECONDS = 600
TIMEOUT_PER_AUDIO_SECOND = 2
PREPARE_TIMEOUT_SECONDS = 120  # ler o áudio do storage e medir a duração

# Quanto o áudio real pode passar do declarado (pausas e arredondamento do aparelho).
TOLERANCE_PERCENT = 10
TOLERANCE_MS = 60_000
# Teto do áudio real: o app para a gravação aos 120 min, e o arquivo pode sair um pouco maior.
MAX_REAL_DURATION_MS = MAX_DURATION_MS + 60_000

_ACTIVE = ("queued", "transcribing")
_JOB_KINDS = (JOB_KIND, SUMMARY_JOB_KIND)

TranscriberFactory = Callable[[], Transcriber]


class _Stop(Exception):
    """Fim sem nova tentativa: a gravação vira `failed` com `code`. `minutes` são os que contam na
    cota; `None` devolve a reserva inteira."""

    def __init__(self, code: str, *, minutes: int | None = None) -> None:
        super().__init__(code)
        self.code = code
        self.minutes = minutes


@dataclass
class _Run:
    """O que a execução precisa depois de soltar a conexão. A reserva é guardada aqui porque
    apagar a gravação apaga também o vínculo com ela."""

    recording_id: UUID
    user_id: UUID
    reservation: quota.Reservation
    storage_key: str | None
    declared_ms: int
    language: str


def _minutes(duration_ms: int) -> int:
    return math.ceil(duration_ms / 60_000)


def limit_ms(declared_ms: int) -> int:
    """O maior áudio real aceito: o menor entre a folga sobre o declarado e o teto absoluto."""
    tolerated = declared_ms + declared_ms * TOLERANCE_PERCENT // 100 + TOLERANCE_MS
    return min(tolerated, MAX_REAL_DURATION_MS)


def timeout_seconds(duration_ms: int) -> float:
    return TIMEOUT_BASE_SECONDS + TIMEOUT_PER_AUDIO_SECOND * duration_ms / 1000


# --- trechos -------------------------------------------------------------------------------


def segments_from(
    result: TranscriptResult, *, low_logprob: float, high_no_speech: float
) -> list[RecordingSegment]:
    """Os trechos com texto, numerados, ainda sem `recording_id`. Nada é inventado: trecho em
    branco sai. Sem `avg_logprob` a confiança é nula; se ele não é um número, é duvidoso."""
    rows = []
    for segment in result.segments:
        text = strip_unstorable(segment.text).strip()
        if not text:
            continue
        logprob, no_speech = segment.avg_logprob, segment.no_speech_prob
        confidence, low = None, False
        if logprob is not None:
            low = math.isnan(logprob) or logprob < low_logprob
            confidence = None if math.isnan(logprob) else math.exp(min(logprob, 0.0))
        if no_speech is not None and no_speech > high_no_speech:
            low = True
        rows.append(
            RecordingSegment(
                idx=len(rows),
                start_ms=segment.start_ms,
                end_ms=segment.end_ms,
                text=text,
                confidence=confidence,
                low_confidence=low,
            )
        )
    return rows


# --- trabalho ------------------------------------------------------------------------------


async def _locked(session: AsyncSession, user_id: UUID, recording_id: UUID) -> Recording | None:
    return await session.scalar(
        select(Recording)
        .where(Recording.id == recording_id, Recording.user_id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


async def _begin(session: AsyncSession, job: Job) -> _Run | None:
    """Relê dono e estado, marca `transcribing` e faz commit. `None`: não há o que fazer."""
    try:
        recording_id = UUID(str(job.payload.get("recording_id")))
    except ValueError:
        raise NonRetryable("trabalho sem gravação válida") from None
    row = await _locked(session, job.user_id, recording_id)
    if row is None:
        # Apagada antes de começar: a reserva que sobrar é fechada por `close_lost`.
        raise NonRetryable("gravação inexistente")
    if row.status not in _ACTIVE:
        return None  # uma execução anterior já fechou tudo
    usage = await find_reservation(session, row)
    if usage is None:
        raise NonRetryable("gravação sem reserva de cota")
    file = await session.get(File, row.audio_file_id) if row.audio_file_id else None
    run = _Run(
        recording_id=row.id,
        user_id=row.user_id,
        reservation=quota.Reservation(usage.id, usage.kind, usage.tier),
        storage_key=file.storage_key if file else None,
        declared_ms=row.duration_ms or 0,
        language=row.language,
    )
    if not consent.is_active(await consent.get_row(session, row.user_id)):
        row.status, row.error_code = "failed", "consent_required"
        await quota.release(session, run.reservation)
        return None
    row.status = "transcribing"
    row.usage_id = usage.id
    await session.commit()
    return run


async def _within[T](seconds: float, work: Awaitable[T], *, minutes: int | None = None) -> T:
    """Espera com prazo. Só o NOSSO prazo vira `timeout`: um `TimeoutError` de dentro (do storage,
    por exemplo) é um erro comum, que volta para a fila. `minutes`: o que contar se o prazo vencer.
    """
    try:
        async with asyncio.timeout(seconds) as deadline:
            return await work
    except TimeoutError:
        if deadline.expired():
            raise _Stop("timeout", minutes=minutes) from None
        raise


async def _read_audio(
    transcriber: Transcriber, storage: Storage, key: str | None
) -> tuple[bytes, int | None]:
    """O áudio e a duração real, medida sem decodificar (`None` se desconhecida)."""
    if key is None:
        raise _Stop("audio_missing")
    try:
        audio = await storage.get(key)
    except FileNotFoundError:
        raise _Stop("audio_missing") from None
    return audio, await transcriber.probe_duration_ms(audio)


async def _transcribe(run: _Run, transcriber: Transcriber, storage: Storage) -> TranscriptResult:
    """A transcrição, só de áudio com duração conhecida e dentro do limite.

    O modelo decodifica o arquivo inteiro na memória, então a conferência vem ANTES. O limite segue
    valendo durante a transcrição, como defesa.

    Falha da preparação devolve a cota inteira. Duração acima do limite conta os minutos
    declarados, e prazo vencido durante a transcrição, os medidos: senão, repetir áudios assim
    gastaria o servidor de graça.
    """
    audio, probed = await _within(
        PREPARE_TIMEOUT_SECONDS, _read_audio(transcriber, storage, run.storage_key)
    )
    if probed is None:
        raise _Stop("duration_unknown")
    limit = limit_ms(run.declared_ms)
    mismatch = _Stop("duration_mismatch", minutes=_minutes(run.declared_ms))
    if probed > limit:
        raise mismatch
    try:
        result = await _within(
            timeout_seconds(probed),
            transcriber.transcribe(audio, language=run.language, limit_ms=limit),
            minutes=_minutes(probed),
        )
    except AudioTooLong:
        raise mismatch from None
    if result.duration_ms > limit:
        raise mismatch
    return result


async def _settle(
    session: AsyncSession, run: _Run, model: str, minutes: int, *, final: bool
) -> None:
    await quota.settle(
        session,
        run.reservation,
        model=model,
        input_tokens=0,
        output_tokens=0,
        minutes=minutes,
        final=final,
    )


async def _store(
    session: AsyncSession,
    run: _Run,
    model: str,
    minutes: int,
    segments: list[RecordingSegment],
) -> None:
    """Grava os trechos, acerta os minutos e enfileira o resumo, SEM commit (é do worker).

    Apagada durante a transcrição: o resultado é descartado e contam só os minutos gastos.
    """
    row = await _locked(session, run.user_id, run.recording_id)
    if row is None or row.status not in _ACTIVE:
        await _settle(session, run, model, minutes, final=True)
        return
    await session.execute(
        delete(RecordingSegment).where(RecordingSegment.recording_id == run.recording_id)
    )
    for segment in segments:
        segment.recording_id = run.recording_id
    session.add_all(segments)
    row.status = "summarizing"
    await enqueue(session, SUMMARY_JOB_KIND, run.user_id, {"recording_id": str(run.recording_id)})
    await _settle(session, run, model, minutes, final=False)


async def _fail(session: AsyncSession, run: _Run, model: str, stop: _Stop) -> None:
    """Marca a falha (se a gravação ainda existe) e fecha a reserva, SEM commit (é do worker)."""
    row = await _locked(session, run.user_id, run.recording_id)
    if row is not None and row.status in _ACTIVE:
        row.status, row.error_code = "failed", stop.code
    if stop.minutes is None:
        await quota.release(session, run.reservation)
    else:
        await _settle(session, run, model, stop.minutes, final=True)
    await session.flush()


async def run_job(
    session: AsyncSession, job: Job, transcriber_factory: TranscriberFactory, storage: Storage
) -> None:
    last_attempt = job.attempts >= job.max_attempts
    run = await _begin(session, job)
    if run is None:
        return
    model = ""
    try:
        transcriber = transcriber_factory()
        model = transcriber.name
        result = await _transcribe(run, transcriber, storage)
    except _Stop as stop:
        await _fail(session, run, model, stop)
        return
    except Exception as exc:
        gone = await session.scalar(
            select(~exists().where(Recording.id == run.recording_id))
        )  # apagada: não haverá nova tentativa que ache a reserva
        if not last_attempt and not gone:
            raise  # nada foi cobrado: o trabalho volta à fila, e a reserva continua valendo
        log.error("transcricao falhou: id=%s erro=%s", run.recording_id, type(exc).__name__)
        unavailable = isinstance(exc, ProviderUnavailable)
        await _fail(
            session, run, model, _Stop("unavailable" if unavailable else "transcription_error")
        )
        return
    settings = get_settings()
    segments = segments_from(
        result, low_logprob=settings.ai_low_logprob, high_no_speech=settings.ai_high_no_speech
    )
    minutes = _minutes(result.duration_ms)
    if segments:
        await _store(session, run, model, minutes, segments)
    else:  # o servidor já gastou a transcrição inteira: os minutos contam
        await _fail(session, run, model, _Stop("no_speech", minutes=minutes))


# --- leitura -------------------------------------------------------------------------------


async def get_transcript(
    session: AsyncSession, user: User, recording_id: UUID, cursor: str | None
) -> TranscriptPage:
    """Os trechos em ordem. Até a transcrição terminar a lista vem vazia: eles entram de uma vez."""
    row = await get_owned(session, user, recording_id)
    if row.status in ("created", "queued"):
        raise HTTPException(
            status.HTTP_409_CONFLICT, "A transcrição desta gravação ainda não começou"
        )
    query = select(RecordingSegment).where(RecordingSegment.recording_id == row.id)
    if cursor is not None:
        query = query.where(RecordingSegment.idx > decode_position(cursor))
    query = query.order_by(RecordingSegment.idx).limit(TRANSCRIPT_PAGE_SIZE + 1)
    rows = list(await session.scalars(query))
    page = rows[:TRANSCRIPT_PAGE_SIZE]
    return TranscriptPage(
        items=[SegmentOut.model_validate(segment) for segment in page],
        next_cursor=encode_position(page[-1].idx) if len(rows) > len(page) else None,
    )


# --- manutenção ----------------------------------------------------------------------------


def _has_job(user_id: ColumnElement[UUID], *conditions: ColumnElement[bool]) -> ColumnElement[bool]:
    return exists().where(Job.user_id == user_id, Job.kind.in_(_JOB_KINDS), *conditions)


async def close_lost(session: AsyncSession, storage: Storage, now: datetime) -> None:
    """Fecha o que nenhum trabalho vai mais fechar (o worker morreu em todas as tentativas).

    Gravação em processamento sem trabalho na fila nem rodando vira `failed`; o áudio fica. E a
    reserva de uma gravação apagada com o trabalho rodando é fechada se ele acabou sem acertá-la.
    """
    alive = _has_job(
        Recording.user_id,
        Job.status.in_(("queued", "running")),
        Job.payload["recording_id"].astext == cast(Recording.id, String),
    )
    lost = await session.scalars(
        select(Recording)
        .where(Recording.status.in_((*_ACTIVE, "summarizing")), ~alive)
        .with_for_update(skip_locked=True)
    )
    for row in list(lost):
        row.status, row.error_code = "failed", "job_lost"
        usage = await find_reservation(session, row)
        if usage is not None:
            await close_reservation(session, usage)

    orphans = await session.scalars(
        select(AiUsage)
        .where(
            AiUsage.ref_type == USAGE_REF,
            AiUsage.ref_id.is_(None),
            AiUsage.status == "reserved",
            ~_has_job(AiUsage.user_id, Job.status == "running"),
        )
        .with_for_update(skip_locked=True)
    )
    for usage in list(orphans):
        await close_reservation(session, usage)
