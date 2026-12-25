"""Gravação de aula: cadastro com consentimento, notas, envio do áudio, retenção e exclusão.

Estados: `created` (cadastro e notas) → `queued` (áudio enviado) → `transcribing` → `summarizing` →
`ready` ou `failed` (de onde `retry` recomeça). O áudio é enviado uma vez só. A transcrição e o
resumo são do worker: o envio só enfileira o trabalho `JOB_KIND`.

Cada tentativa usa UMA reserva de cota (`ai_usage.ref_type = USAGE_REF`), feita no envio com os
minutos declarados e os tokens estimados do resumo.

Ordem das travas: gravação, arquivo, trabalho, uso de IA. Nenhum conteúdo vai para log.
"""

from datetime import timedelta
from math import ceil
from uuid import UUID, uuid4

from fastapi import HTTPException, UploadFile, status
from sqlalchemy import and_, delete, exists, func, or_, select, tuple_, update
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.config import get_settings
from estudos.core.jobs import Job, enqueue
from estudos.core.pagination import decode_cursor, encode_cursor
from estudos.core.storage import Storage
from estudos.modules.ai import policy, quota
from estudos.modules.ai.consent import CONSENT_VERSION
from estudos.modules.ai.models import AiUsage, Recording, RecordingSegment
from estudos.modules.ai.providers.base import LLMRequest
from estudos.modules.ai.recording_schemas import SUMMARY_MAX_TOKENS
from estudos.modules.ai.schemas import (
    RecordingIn,
    RecordingNote,
    RecordingOut,
    RecordingPage,
    RecordingPatch,
)
from estudos.modules.ai.tiers import tier_for
from estudos.modules.files import service as files_service
from estudos.modules.files.models import File
from estudos.modules.subjects.service import get_visible_subject
from estudos.modules.users import clock
from estudos.modules.users.models import User

JOB_KIND = "ai.transcribe"
SUMMARY_JOB_KIND = "ai.summarize"
USAGE_REF = "recording"  # `ai_usage.ref_type`
MAX_OPEN = 5  # gravações fora de `ready` e `failed` por usuário
PAGE_SIZE = 20
LANGUAGE = "pt"

# Estimativa do resumo, feita antes de existir transcrição: fala rápida dá cerca de mil caracteres
# por minuto. A duração tem teto, então a estimativa também tem.
_CHARS_PER_MINUTE = 1000
_PROMPT_CHARS = 11_000  # instruções, preferências e as marcas de até 200 notas


def _not_found() -> HTTPException:
    return HTTPException(status.HTTP_404_NOT_FOUND, "Gravação não encontrada")


def _check_allowed(user: User) -> None:
    if not policy.can_record_lesson(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail={"code": "recording_not_allowed"})


async def get_owned(
    session: AsyncSession, user: User, recording_id: UUID, *, lock: bool = False
) -> Recording:
    """A gravação do próprio usuário; a de outro é o mesmo 404 de um id que não existe."""
    query = select(Recording).where(Recording.id == recording_id, Recording.user_id == user.id)
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    row = await session.scalar(query)
    if row is None:
        raise _not_found()
    return row


async def find_locked(session: AsyncSession, user_id: UUID, recording_id: UUID) -> Recording | None:
    """Para o worker: a gravação travada e relida do banco, ou `None` se foi apagada."""
    return await session.scalar(
        select(Recording)
        .where(Recording.id == recording_id, Recording.user_id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


# --- cadastro ------------------------------------------------------------------------------


async def _check_open(session: AsyncSession, user: User) -> None:
    # Uma criação por vez por usuário até o commit: a contagem abaixo já vê a anterior.
    await session.execute(
        select(
            func.pg_advisory_xact_lock(func.hashtext("ai_recordings"), func.hashtext(str(user.id)))
        )
    )
    opened = await session.scalar(
        select(func.count())
        .select_from(Recording)
        .where(Recording.user_id == user.id, Recording.status.not_in(("ready", "failed")))
    )
    if opened >= MAX_OPEN:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Você já tem gravações demais em aberto. Envie ou apague uma e tente de novo.",
        )


async def create(session: AsyncSession, user: User, body: RecordingIn) -> Recording:
    _check_allowed(user)
    if body.consent_version != CONSENT_VERSION:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "O texto do consentimento mudou. Leia a versão atual e aceite de novo.",
        )
    await get_visible_subject(session, user, body.subject_id)
    await _check_open(session, user)
    now = clock.utcnow()
    row = Recording(
        id=uuid4(),
        user_id=user.id,
        subject_id=body.subject_id,
        title=body.title or f"Aula de {clock.local_today(user, now):%d/%m/%Y}",
        status="created",
        notes=[],
        consent_at=now,
        consent_version=body.consent_version,
        retention_days=body.retention_days,
        language=LANGUAGE,
        created_at=now,
    )
    session.add(row)
    await session.flush()
    return row


async def list_recordings(session: AsyncSession, user: User, cursor: str | None) -> RecordingPage:
    """Da mais nova à mais antiga."""
    query = select(Recording).where(Recording.user_id == user.id)
    if cursor is not None:
        query = query.where(
            tuple_(Recording.created_at, Recording.id) < tuple_(*decode_cursor(cursor))
        )
    query = query.order_by(Recording.created_at.desc(), Recording.id.desc())
    rows = list(await session.scalars(query.limit(PAGE_SIZE + 1)))
    page = rows[:PAGE_SIZE]
    return RecordingPage(
        items=[RecordingOut.model_validate(row) for row in page],
        next_cursor=(
            encode_cursor(page[-1].created_at, page[-1].id) if len(rows) > PAGE_SIZE else None
        ),
    )


async def edit(
    session: AsyncSession, user: User, recording_id: UUID, body: RecordingPatch
) -> Recording:
    """Muda título e retenção em qualquer estado. O prazo continua contado a partir do envio."""
    row = await get_owned(session, user, recording_id, lock=True)
    if body.title is not None:
        row.title = body.title
    if body.retention_days is not None:
        if row.delete_after is not None:
            row.delete_after += timedelta(days=body.retention_days - row.retention_days)
        row.retention_days = body.retention_days
    await session.flush()
    return row


async def put_notes(
    session: AsyncSession, user: User, recording_id: UUID, notes: list[RecordingNote]
) -> Recording:
    """Substitui as notas. São as notas da aula: depois do envio do áudio não mudam mais (409)."""
    row = await get_owned(session, user, recording_id, lock=True)
    if row.status != "created":
        raise HTTPException(
            status.HTTP_409_CONFLICT, "O áudio já foi enviado: as notas não mudam mais"
        )
    row.notes = [note.model_dump() for note in notes]
    await session.flush()
    return row


# --- áudio ---------------------------------------------------------------------------------


def _estimate(minutes: int, notes: list[dict]) -> int:
    """Tokens do resumo desta gravação, para a reserva."""
    task = "recording_summary"
    request = LLMRequest(
        task=task, tier=tier_for(task), system="", messages=[], max_tokens=SUMMARY_MAX_TOKENS
    )
    chars = _PROMPT_CHARS + minutes * _CHARS_PER_MINUTE + sum(len(note["text"]) for note in notes)
    return quota.estimate_tokens(chars, request)


async def _check_queue(session: AsyncSession, user: User) -> None:
    # A mesma trava da geração: um pedido por vez por usuário até o commit.
    await session.execute(
        select(func.pg_advisory_xact_lock(func.hashtext("ai_jobs"), func.hashtext(str(user.id))))
    )
    queued = await session.scalar(
        select(func.count()).select_from(Job).where(Job.user_id == user.id, Job.status == "queued")
    )
    if queued >= get_settings().ai_max_queued_jobs_per_user:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Você já tem pedidos demais na fila. Espere um terminar e tente de novo.",
        )


async def _bind_audio(
    session: AsyncSession, user: User, row: Recording, file_id: UUID, duration_ms: int
) -> None:
    file = await files_service.get_owned_file(session, user, file_id, lock=True)
    if await session.scalar(select(File.id).where(File.id == file.id, files_service.in_use())):
        raise HTTPException(status.HTTP_409_CONFLICT, files_service.FILE_IN_USE)
    row.audio_file_id = file.id
    row.duration_ms = duration_ms
    row.status = "queued"
    row.delete_after = clock.utcnow() + timedelta(days=row.retention_days)
    await session.flush()


async def upload_audio(
    session: AsyncSession,
    storage: Storage,
    user: User,
    recording_id: UUID,
    upload: UploadFile,
    duration_ms: int,
) -> Recording:
    """Guarda o áudio, reserva a cota e enfileira a transcrição, tudo em um commit (o de
    `quota.reserve`). Se algo falhar antes dele, nada fica: nem linha, nem bytes."""
    _check_allowed(user)
    # A trava faz de dois envios simultâneos um 202 e um 409.
    row = await get_owned(session, user, recording_id, lock=True)
    if row.status != "created":
        raise HTTPException(status.HTTP_409_CONFLICT, "O áudio desta gravação já foi enviado")
    await _check_queue(session, user)
    data = await files_service.read_upload(upload, limit=files_service.MAX_AUDIO_BYTES)
    file = await files_service.store_audio(session, storage, user, data)
    minutes = ceil(duration_ms / 60_000)
    try:
        await _bind_audio(session, user, row, file.id, duration_ms)
        await enqueue(session, JOB_KIND, user.id, {"recording_id": str(row.id)})
        reservation = await quota.reserve(
            session,
            user,
            "recording",
            tier=tier_for("recording_summary"),
            est_tokens=_estimate(minutes, row.notes),
            minutes=minutes,
            ref_type=USAGE_REF,
            ref_id=row.id,
        )
    except BaseException:  # inclui cota negada (429) e cancelamento
        await files_service.discard_bytes(storage, file.storage_key)
        raise
    await _link_usage(session, row, reservation)
    return row


async def _link_usage(
    session: AsyncSession, row: Recording, reservation: quota.Reservation
) -> None:
    """Já confirmado: o worker pode ter começado, ou o aluno apagado. Só esta coluna muda."""
    await session.execute(
        update(Recording)
        .where(Recording.id == row.id)
        .values(usage_id=reservation.usage_id)
        .execution_options(synchronize_session=False)
    )


async def retry(session: AsyncSession, user: User, recording_id: UUID) -> Recording:
    """Recomeça a gravação que falhou, com uma reserva nova. FAZ O COMMIT (em `quota.reserve`).

    Com a transcrição já feita, só o resumo roda outra vez e nenhum minuto é cobrado. Sem ela, a
    aula é transcrita de novo e os minutos contam. Falha do próprio áudio não recomeça (409).
    """
    _check_allowed(user)
    # A trava faz de dois pedidos simultâneos um 202 e um 409.
    row = await get_owned(session, user, recording_id, lock=True)
    if row.status != "failed":
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Só uma gravação que falhou pode ser tentada de novo"
        )
    if not row.retryable:
        raise HTTPException(
            status.HTTP_409_CONFLICT, {"code": "not_retryable", "error_code": row.error_code}
        )
    transcribed = await session.scalar(
        select(exists().where(RecordingSegment.recording_id == row.id))
    )
    if not transcribed and row.audio_file_id is None:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "O áudio desta gravação não está mais disponível"
        )
    await _check_open(session, user)
    await _check_queue(session, user)
    minutes = ceil((row.duration_ms or 0) / 60_000)
    row.status = "summarizing" if transcribed else "queued"
    row.error_code = row.usage_id = None
    kind = SUMMARY_JOB_KIND if transcribed else JOB_KIND
    await enqueue(session, kind, user.id, {"recording_id": str(row.id)})
    reservation = await quota.reserve(
        session,
        user,
        "recording",
        tier=tier_for("recording_summary"),
        est_tokens=_estimate(minutes, row.notes),
        minutes=0 if transcribed else minutes,
        ref_type=USAGE_REF,
        ref_id=row.id,
    )
    await _link_usage(session, row, reservation)
    return row


# --- apagar --------------------------------------------------------------------------------


async def find_reservation(session: AsyncSession, row: Recording) -> AiUsage | None:
    """A reserva da gravação. `usage_id` é gravado depois do commit que libera o trabalho, então o
    vínculo inverso (`ref_id`) também vale; entre várias, a que está aberta e é a mais nova. O
    reparo do JSON do resumo aponta para a mesma gravação, mas é outra reserva."""
    linked = and_(
        AiUsage.kind == "recording", AiUsage.ref_type == USAGE_REF, AiUsage.ref_id == row.id
    )
    return await session.scalar(
        select(AiUsage)
        .where(AiUsage.user_id == row.user_id, or_(AiUsage.id == row.usage_id, linked))
        .order_by((AiUsage.status == "reserved").desc(), AiUsage.created_at.desc())
        .limit(1)
    )


async def close_reservation(session: AsyncSession, usage: AiUsage) -> None:
    """Fecha a reserva que ninguém mais vai acertar: o que já foi gasto conta, o resto volta."""
    reservation = quota.Reservation(usage.id, usage.kind, usage.tier)
    if usage.minutes or usage.input_tokens or usage.output_tokens:
        # A transcrição já foi feita: os minutos gastos continuam contando.
        await quota.settle(
            session, reservation, model=usage.model or "", input_tokens=0, output_tokens=0
        )
    else:
        await quota.release(session, reservation)


async def _close_usage(session: AsyncSession, user_id: UUID, recording_id: UUID) -> None:
    """Cancela o que está na fila e fecha a reserva da gravação que vai sumir.

    Com um trabalho rodando a reserva fica aberta: é ele quem sabe o que gastou e a acerta.
    """
    mine = and_(Job.user_id == user_id, Job.payload["recording_id"].astext == str(recording_id))
    await session.execute(
        update(Job)
        .where(mine, Job.status == "queued")
        .values(status="cancelled", finished_at=clock.utcnow())
        .execution_options(synchronize_session=False)
    )
    running = await session.scalar(
        select(func.count()).select_from(Job).where(mine, Job.status == "running")
    )
    entries = list(
        await session.scalars(
            select(AiUsage)
            .where(AiUsage.ref_type == USAGE_REF, AiUsage.ref_id == recording_id)
            .with_for_update()
        )
    )
    for usage in entries:
        usage.ref_id = None  # o uso fica (só números), sem apontar para a gravação apagada
        if not running:
            await close_reservation(session, usage)
    await session.flush()


async def delete_row(session: AsyncSession, row: Recording) -> str | None:
    """Apaga a gravação (já travada), em qualquer estado, com trechos e arquivo, SEM commit.

    Devolve a chave dos bytes, que quem chama apaga depois do commit.
    """
    file = None
    if row.audio_file_id is not None:
        file = await session.get(File, row.audio_file_id, with_for_update=True)
    await _close_usage(session, row.user_id, row.id)
    # Os trechos saem em cascata no banco.
    await session.execute(delete(Recording).where(Recording.id == row.id))
    if file is None:
        return None
    # Um arquivo tem um uso só; `in_use` é defesa caso outro lugar ainda aponte para ele.
    return await session.scalar(
        delete(File).where(File.id == file.id, ~files_service.in_use()).returning(File.storage_key)
    )


async def remove(session: AsyncSession, storage: Storage, user: User, recording_id: UUID) -> None:
    """Apaga a gravação do usuário e, depois do commit, os bytes do áudio."""
    row = await get_owned(session, user, recording_id, lock=True)
    key = await delete_row(session, row)
    await session.commit()
    if key is not None:
        await files_service.discard_bytes(storage, key)
