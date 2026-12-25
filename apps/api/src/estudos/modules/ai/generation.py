"""Geração de material: o pedido (rota), o trabalho (worker), o rascunho e o "salvar".

A rota só valida, reserva a cota e enfileira, tudo em um commit; o provedor nunca é chamado nela.
O trabalho `ai.generate` (`run_job`) segue sempre esta ordem:
1. marca `running` e faz commit (`_begin`);
2. lê as fontes e monta o pedido; PDFs são extraídos sem conexão (`_prepare`);
3. chama o provedor, sem transação nem conexão, com prazo máximo, e no máximo um reparo;
4. em uma transação nova grava resultado, estado e acerto da cota (`_finish`). O commit dela é do
   worker, que antes confere se o trabalho ainda é dele.

Reexecutar é seguro: geração já fechada não chama o provedor, e uma reserva só é acertada uma vez.
Falha da geração não é falha do trabalho: a geração vira `failed` com `error_code` e o trabalho
termina. Só fila de PDF cheia e defeito interno antes da chamada voltam para a fila.

Ordem das travas: geração, trabalho, uso de IA. Nenhum conteúdo vai para log.

Limite conhecido: uma reserva que espera na fila mais de `quota.RESERVATION_TTL` deixa de contar
até ser acertada, então com o worker parado o teto pode ser passado por poucas gerações.
"""

import asyncio
import json
import logging
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from uuid import UUID, uuid4

from fastapi import HTTPException, status
from sqlalchemy import String, cast, delete, exists, func, select, tuple_, update
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.config import get_settings
from estudos.core.jobs import Job, NonRetryable, enqueue
from estudos.core.pagination import decode_cursor, encode_cursor
from estudos.core.storage import Storage
from estudos.modules.ai import consent, preferences, quota
from estudos.modules.ai.attachments import AttachmentError, material_pdf_text
from estudos.modules.ai.context import MAX_MATERIAL_CHARS, TRUNCATION_NOTE, build_context
from estudos.modules.ai.generation_schemas import (
    MAX_COUNT,
    OUTPUT_MODELS,
    InvalidOutput,
    Kind,
    parse_output,
    validate_output,
)
from estudos.modules.ai.models import AiGeneration, AiUsage, Recording, RecordingSegment
from estudos.modules.ai.prompts import generation_system, repair_system, wrap_material
from estudos.modules.ai.providers.base import (
    LLMBlock,
    LLMMessage,
    LLMProvider,
    LLMRequest,
    LLMResult,
    ProviderError,
    ProviderRefused,
    ProviderTimeout,
    ProviderUnavailable,
    ProviderUsage,
)
from estudos.modules.ai.schemas import (
    GenerationDetail,
    GenerationIn,
    GenerationOut,
    GenerationPage,
    GenerationSavedOut,
    SaveToSubjectIn,
)
from estudos.modules.ai.sharing import AI_LABEL, TITLE_MAX
from estudos.modules.ai.tiers import tier_for
from estudos.modules.files.models import File
from estudos.modules.materials.models import Flashcard, Material
from estudos.modules.materials.schemas import MaterialOut
from estudos.modules.subjects.models import Subject, Topic
from estudos.modules.subjects.service import get_visible_subject
from estudos.modules.users import clock
from estudos.modules.users.models import User

log = logging.getLogger(__name__)

JOB_KIND = "ai.generate"
USAGE_REF = "ai_generation"  # `ai_usage.ref_type`
DRAFT_TTL = timedelta(days=30)
MAX_ACTIVE = 20  # gerações em `queued` ou `running` por usuário
DEFAULT_COUNT = 10
PAGE_SIZE = 20
MAX_TRANSCRIPT_CHARS = 60_000  # cerca de 20 mil tokens: uma aula de uma hora

# A resposta de um simulado grande passa dos 60 s do Tutor. O provedor corta cada tentativa em
# `CALL_TIMEOUT_SECONDS`; `CALL_DEADLINE_SECONDS` limita a chamada inteira, com a nova tentativa e
# a espera por vaga, para o trabalho nunca ficar preso.
CALL_TIMEOUT_SECONDS = 180
CALL_DEADLINE_SECONDS = 240

_MAX_TOKENS = {"summary": 3000, "guide": 3000, "exam_review": 3500, "mindmap": 2500}
_TOKENS_PER_ITEM = {"flashcards": 120, "exercises": 300, "simulado": 300}
_ACTIVE = ("queued", "running")
_READABLE_KINDS = ("note", "pdf")

LABEL_FREE_TEXT = "texto enviado pelo aluno"
LABEL_TRANSCRIPT = "transcrição de aula (trechos com [?] são incertos)"

NOT_READY = "Esta geração ainda não está pronta"
ALREADY_SAVED = "Este material já foi salvo"
_UNREADABLE_KIND = "Escolha só notas e PDFs como material de apoio"

ProviderFactory = Callable[[], LLMProvider]


def _not_found() -> HTTPException:
    return HTTPException(status.HTTP_404_NOT_FOUND, "Geração não encontrada")


# --- pedido ao modelo ----------------------------------------------------------------------


@dataclass(frozen=True)
class _Source:
    """O que o aluno escolheu, como gravado em `params` e `source`."""

    kind: Kind
    count: int | None
    subject_id: UUID
    topic_id: UUID | None
    material_ids: tuple[UUID, ...]
    free_text: str | None
    recording_id: UUID | None


async def _materials_are_readable(session: AsyncSession, user: User, ids: Sequence[UUID]) -> bool:
    """`False` se algum não tem texto para a IA ler (link, imagem, PDF sem arquivo...)."""
    rows = await session.execute(
        select(Material.kind, Material.file_id).where(
            Material.id.in_(ids), Material.user_id == user.id
        )
    )
    return all(
        kind in _READABLE_KINDS and (kind != "pdf" or file_id is not None) for kind, file_id in rows
    )


async def _transcript(session: AsyncSession, user: User, recording_id: UUID) -> str:
    """Texto da gravação pronta do próprio usuário; qualquer outra é o mesmo 404."""
    found = await session.scalar(
        select(Recording.id).where(
            Recording.id == recording_id,
            Recording.user_id == user.id,
            Recording.status == "ready",
        )
    )
    if found is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Gravação não encontrada")
    segments = await session.execute(
        select(RecordingSegment.text, RecordingSegment.low_confidence)
        .where(RecordingSegment.recording_id == recording_id)
        .order_by(RecordingSegment.idx)
    )
    text = "\n".join(f"[?] {line}" if low else line for line, low in segments)
    if len(text) > MAX_TRANSCRIPT_CHARS:
        text = f"{text[:MAX_TRANSCRIPT_CHARS]}\n{TRUNCATION_NOTE}"
    return text


async def _build_request(
    session: AsyncSession,
    user: User,
    source: _Source,
    pdf_text: Callable | None,
) -> tuple[LLMRequest, list[str]]:
    """O pedido e os rótulos legíveis do que entrou nele. 404 e 422 do contexto sobem."""
    prefs = await preferences.get(session, user)
    context = await build_context(
        session,
        user,
        subject_id=source.subject_id,
        topic_id=source.topic_id,
        question_id=None,
        material_ids=source.material_ids,
        reveal_official_solution=False,
        use_history=consent.effective_use_history(user, await consent.get_row(session, user.id)),
        preferences=prefs,
        pdf_text=pdf_text,
    )
    parts = [context.text]
    materials = sum(used.startswith("material:") for used in context.sources_used)
    sources = [used for used in context.sources_used if not used.startswith("material:")]
    if materials:
        sources.append("1 material" if materials == 1 else f"{materials} materiais")
    if source.recording_id is not None:
        transcript = await _transcript(session, user, source.recording_id)
        parts.append(wrap_material(LABEL_TRANSCRIPT, transcript))
        sources.append("gravação")
    if source.free_text:
        parts.append(wrap_material(LABEL_FREE_TEXT, source.free_text))
        sources.append("texto")

    task = f"generation_{source.kind}"
    request = LLMRequest(
        task=task,
        tier=tier_for(task),
        system=generation_system(source.kind, prefs, source.count),
        messages=[_user_message("\n\n".join(parts))],
        max_tokens=(
            _MAX_TOKENS.get(source.kind) or 300 + _TOKENS_PER_ITEM[source.kind] * source.count
        ),
    )
    return request, sources


def _user_message(text: str) -> LLMMessage:
    return LLMMessage(role="user", blocks=[LLMBlock(kind="text", text=text)])


def _chars(request: LLMRequest) -> int:
    return len(request.system) + sum(len(b.text or "") for m in request.messages for b in m.blocks)


# --- criar ---------------------------------------------------------------------------------


async def create(session: AsyncSession, user: User, body: GenerationIn) -> AiGeneration:
    """Valida, reserva a cota e enfileira. FAZ O COMMIT (em `quota.reserve`), tudo junto."""
    material_ids = tuple(dict.fromkeys(body.material_ids))
    source = _Source(
        kind=body.kind,
        count=(body.count or DEFAULT_COUNT) if body.kind in MAX_COUNT else None,
        subject_id=body.subject_id,
        topic_id=body.topic_id,
        material_ids=material_ids,
        free_text=body.free_text,
        recording_id=body.recording_id,
    )
    has_pdf = False

    async def note_pdf(_file: File) -> None:
        nonlocal has_pdf
        has_pdf = True

    # O próprio pedido valida matéria, assunto, materiais e gravação. Os PDFs só são lidos no
    # worker: aqui contam pelo teto de texto dos materiais.
    request, _ = await _build_request(session, user, source, note_pdf)
    if not await _materials_are_readable(session, user, material_ids):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, _UNREADABLE_KIND)
    chars = _chars(request) + (MAX_MATERIAL_CHARS if has_pdf else 0)

    # Uma criação por vez por usuário até o commit: a contagem abaixo já vê a anterior.
    await session.execute(
        select(func.pg_advisory_xact_lock(func.hashtext("ai_jobs"), func.hashtext(str(user.id))))
    )
    queued = await session.scalar(
        select(func.count()).select_from(Job).where(Job.user_id == user.id, Job.status == "queued")
    )
    active = await session.scalar(
        select(func.count())
        .select_from(AiGeneration)
        .where(AiGeneration.user_id == user.id, AiGeneration.status.in_(_ACTIVE))
    )
    if queued >= get_settings().ai_max_queued_jobs_per_user or active >= MAX_ACTIVE:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Você já tem pedidos demais na fila. Espere um terminar para criar outro.",
        )

    now = clock.utcnow()
    generation = AiGeneration(
        id=uuid4(),
        user_id=user.id,
        subject_id=source.subject_id,
        topic_id=source.topic_id,
        kind=source.kind,
        params={"count": source.count},
        source={
            "material_ids": [str(id_) for id_ in material_ids],
            "free_text": source.free_text,
            "recording_id": str(source.recording_id) if source.recording_id else None,
        },
        status="queued",
        created_at=now,
        expires_at=now + DRAFT_TTL,
    )
    session.add(generation)
    await enqueue(session, JOB_KIND, user.id, {"generation_id": str(generation.id)})
    # O commit da reserva leva a geração e o trabalho juntos; negada (429), nada disso fica.
    await quota.reserve(
        session,
        user,
        "generation",
        tier=request.tier,
        est_tokens=quota.estimate_tokens(chars, request),
        ref_type=USAGE_REF,
        ref_id=generation.id,
    )
    return generation


# --- trabalho ------------------------------------------------------------------------------


class _Stop(Exception):
    """A geração termina em `failed` com `code`, sem nova tentativa."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class _Gone(Exception):
    """O aluno cancelou ou apagou a geração durante o trabalho."""


@dataclass
class _Charge:
    """Uma reserva e o que o provedor cobrou por ela (`None`: nada informado)."""

    reservation: quota.Reservation
    usage: ProviderUsage | None = None


@dataclass
class _Run:
    """Estado de uma execução. Só valores: a sessão perde os objetos entre as transações."""

    id: UUID
    user_id: UUID
    source: _Source
    charges: list[_Charge] = field(default_factory=list)


async def _get(
    session: AsyncSession, user_id: UUID, generation_id: UUID, *, lock: bool = False
) -> AiGeneration | None:
    query = select(AiGeneration).where(
        AiGeneration.id == generation_id, AiGeneration.user_id == user_id
    )
    if lock:
        query = query.with_for_update()
    return await session.scalar(query.execution_options(populate_existing=True))


async def _reservation(session: AsyncSession, row: AiGeneration) -> quota.Reservation | None:
    usage = await session.scalar(
        select(AiUsage).where(
            AiUsage.user_id == row.user_id,
            AiUsage.kind == "generation",
            AiUsage.ref_type == USAGE_REF,
            AiUsage.ref_id == row.id,
        )
    )
    return quota.Reservation(usage.id, usage.kind, usage.tier) if usage is not None else None


async def _forget_usage_ref(session: AsyncSession, generation_ids: Sequence[UUID]) -> None:
    """O uso de IA fica (só números), sem apontar para a geração apagada."""
    await session.execute(
        update(AiUsage)
        .where(AiUsage.ref_type == USAGE_REF, AiUsage.ref_id.in_(generation_ids))
        .values(ref_id=None)
        .execution_options(synchronize_session=False)
    )


async def _begin(session: AsyncSession, job: Job) -> _Run | None:
    """Relê dono e estado, marca `running` e faz commit. `None`: não há o que fazer."""
    try:
        generation_id = UUID(str(job.payload.get("generation_id")))
    except ValueError:
        raise NonRetryable("trabalho sem geração válida") from None
    row = await _get(session, job.user_id, generation_id, lock=True)
    if row is None:
        raise NonRetryable("geração inexistente")
    if row.status not in (*_ACTIVE, "cancelled"):
        return None  # uma execução anterior já fechou tudo
    reservation = await _reservation(session, row)
    if reservation is None:
        raise NonRetryable("geração sem reserva de cota")
    if row.status == "cancelled":
        await quota.release(session, reservation)
        return None
    recording_id = row.source.get("recording_id")
    run = _Run(
        id=row.id,
        user_id=row.user_id,
        source=_Source(
            kind=row.kind,
            count=row.params.get("count"),
            subject_id=row.subject_id,
            topic_id=row.topic_id,
            material_ids=tuple(UUID(id_) for id_ in row.source.get("material_ids", [])),
            free_text=row.source.get("free_text"),
            recording_id=UUID(recording_id) if recording_id else None,
        ),
        charges=[_Charge(reservation)],
    )
    row.status = "running"
    row.usage_id = reservation.usage_id
    await session.commit()
    return run


async def _load_user(session: AsyncSession, run: _Run) -> User:
    """O dono, se a geração segue ativa e o consentimento de IA também."""
    row = await _get(session, run.user_id, run.id)
    if row is None or row.status not in _ACTIVE:
        raise _Gone
    user = await session.get(User, run.user_id)
    if user is None:
        raise _Gone
    if not consent.is_active(await consent.get_row(session, user.id)):
        raise _Stop("consent_required")
    return user


async def _prepare(
    session: AsyncSession, storage: Storage, run: _Run
) -> tuple[LLMRequest, list[str]]:
    """Monta o pedido e devolve a conexão. `AttachmentError("busy")` sobe: é para tentar depois."""
    texts: dict[UUID, str] = {}
    try:
        if run.source.material_ids:
            user = await _load_user(session, run)
            files: list[File] = []

            async def collect(file: File) -> None:
                files.append(file)

            await _build_request(session, user, run.source, collect)
            if not await _materials_are_readable(session, user, run.source.material_ids):
                raise _Stop("source_unreadable")
            await session.commit()
            session.expunge_all()  # a leitura abaixo demora: tudo é relido depois
            for file in files:
                text = await material_pdf_text(session, storage, file)
                if text is None:
                    raise _Stop("source_unreadable")
                texts[file.id] = text

        async def pdf_text(file: File) -> str | None:
            return texts.get(file.id)

        user = await _load_user(session, run)
        prepared = await _build_request(session, user, run.source, pdf_text)
    except HTTPException:  # matéria, assunto, material ou gravação que sumiu depois do pedido
        raise _Stop("source_missing") from None
    await session.commit()
    session.expunge_all()  # depois da chamada, consentimento e dono são lidos de novo do banco
    return prepared


async def _call(provider: LLMProvider, request: LLMRequest, charge: _Charge) -> str:
    """Uma chamada com prazo máximo. Anota em `charge` o que foi cobrado, mesmo na falha."""
    try:
        async with asyncio.timeout(CALL_DEADLINE_SECONDS):
            result: LLMResult = await provider.complete(request)
    except (ProviderTimeout, TimeoutError):
        raise _Stop("timeout") from None
    except ProviderUnavailable:
        raise _Stop("unavailable") from None
    except ProviderError as exc:
        charge.usage = exc.usage
        raise _Stop("refused" if isinstance(exc, ProviderRefused) else "provider_error") from None
    except Exception as exc:  # defeito no adaptador: só a classe vai para o log
        log.error("provedor de ia falhou: task=%s erro=%s", request.task, type(exc).__name__)
        raise _Stop("provider_error") from None
    charge.usage = ProviderUsage(result.input_tokens, result.output_tokens, result.model)
    if result.stop_reason == "refusal":
        raise _Stop("refused")
    if not result.text.strip():
        raise _Stop("provider_error")
    return result.text


def _repair_request(request: LLMRequest, kind: Kind, raw: str, errors: list[str]) -> LLMRequest:
    schema = json.dumps(OUTPUT_MODELS[kind].model_json_schema(), ensure_ascii=False)
    problem = f"{raw}\n\nErros encontrados:\n" + "\n".join(f"- {error}" for error in errors)
    return LLMRequest(
        task="json_repair",
        tier=tier_for("json_repair"),
        system=repair_system(),
        messages=[
            _user_message(
                f"Esquema esperado:\n{schema}\n\n{wrap_material('JSON inválido', problem)}"
            )
        ],
        max_tokens=request.max_tokens,
    )


async def _produce(
    session: AsyncSession, provider: LLMProvider, run: _Run, request: LLMRequest
) -> dict:
    """O resultado validado, com no máximo um reparo (reserva própria, acertada junto)."""
    kind, count = run.source.kind, run.source.count
    raw = await _call(provider, request, run.charges[0])
    try:
        return parse_output(kind, raw, count)
    except InvalidOutput as exc:
        repair = _repair_request(request, kind, raw, exc.errors)

    user = await _load_user(session, run)  # não paga o reparo de algo cancelado
    try:
        reservation = await quota.reserve(
            session,
            user,
            "repair",
            tier=repair.tier,
            est_tokens=quota.estimate_tokens(_chars(repair), repair),
            ref_type=USAGE_REF,
            ref_id=run.id,
        )
    except quota.QuotaExceeded:
        raise _Stop("invalid_output") from None
    run.charges.append(_Charge(reservation))
    try:
        return parse_output(kind, await _call(provider, repair, run.charges[1]), count)
    except (InvalidOutput, _Stop):
        raise _Stop("invalid_output") from None


async def _finish(
    session: AsyncSession,
    run: _Run,
    *,
    result: dict | None = None,
    sources: Sequence[str] = (),
    error: str | None = None,
) -> None:
    """Grava o fim da geração e acerta a cota na mesma transação, SEM commit (é do worker).

    Cancelada, apagada ou já fechada por outra execução: o resultado é descartado e contam só os
    tokens que o provedor já cobrou.
    """
    row = await _get(session, run.user_id, run.id, lock=True)
    stored = False
    if row is None:
        await _forget_usage_ref(session, [run.id])
    elif row.status in _ACTIVE:
        stored = result is not None
        row.status = "ready" if stored else "failed"
        row.result = result
        row.error_code = error
        row.source = {**row.source, "used": list(sources)}
        row.finished_at = clock.utcnow()
    for charge in run.charges:
        if stored and charge.usage is not None:
            await quota.settle(
                session,
                charge.reservation,
                model=charge.usage.model,
                input_tokens=charge.usage.input_tokens,
                output_tokens=charge.usage.output_tokens,
            )
        else:
            await quota.settle_failed(session, charge.reservation, usage=charge.usage)
    await session.flush()


async def _back_to_queue(session: AsyncSession, run: _Run) -> None:
    await session.execute(
        update(AiGeneration)
        .where(AiGeneration.id == run.id, AiGeneration.status == "running")
        .values(status="queued")
        .execution_options(synchronize_session=False)
    )
    await session.commit()


async def run_job(
    session: AsyncSession, job: Job, provider_factory: ProviderFactory, storage: Storage
) -> None:
    last_attempt = job.attempts >= job.max_attempts
    run = await _begin(session, job)
    if run is None:
        return
    try:
        request, sources = await _prepare(session, storage, run)
        try:
            provider = provider_factory()
        except ProviderUnavailable:
            raise _Stop("unavailable") from None
        result = await _produce(session, provider, run, request)
        await _finish(session, run, result=result, sources=sources)
    except _Gone:
        await session.rollback()
        await _finish(session, run)
    except _Stop as stop:
        await session.rollback()
        await _finish(session, run, error=stop.code)
    except Exception as exc:
        await session.rollback()
        busy = isinstance(exc, AttachmentError) and exc.code == "busy"
        spent = any(charge.usage is not None for charge in run.charges)
        if not last_attempt and not spent:
            # Nada foi pago: o trabalho volta à fila com espera, e a reserva continua valendo.
            await _back_to_queue(session, run)
            raise
        log.error("geracao falhou: id=%s erro=%s", run.id, type(exc).__name__)
        await _finish(session, run, error="busy" if busy else "internal_error")


# --- rascunho ------------------------------------------------------------------------------


def _out(row: AiGeneration) -> dict:
    return {
        "id": row.id,
        "kind": row.kind,
        "status": row.status,
        "subject_id": row.subject_id,
        "topic_id": row.topic_id,
        "count": row.params.get("count"),
        "error_code": row.error_code,
        "sources_used": row.source.get("used", []),
        "saved_material_ids": row.saved_material_ids,
        "created_at": row.created_at,
        "finished_at": row.finished_at,
        "expires_at": row.expires_at,
    }


def _detail(row: AiGeneration) -> GenerationDetail:
    return GenerationDetail(**_out(row), result=row.result)


async def list_generations(session: AsyncSession, user: User, cursor: str | None) -> GenerationPage:
    """Da mais nova à mais antiga; as canceladas não aparecem."""
    query = select(AiGeneration).where(
        AiGeneration.user_id == user.id, AiGeneration.status != "cancelled"
    )
    if cursor is not None:
        query = query.where(
            tuple_(AiGeneration.created_at, AiGeneration.id) < tuple_(*decode_cursor(cursor))
        )
    query = query.order_by(AiGeneration.created_at.desc(), AiGeneration.id.desc())
    rows = list(await session.scalars(query.limit(PAGE_SIZE + 1)))
    page = rows[:PAGE_SIZE]
    return GenerationPage(
        items=[GenerationOut(**_out(row)) for row in page],
        next_cursor=(
            encode_cursor(page[-1].created_at, page[-1].id) if len(rows) > PAGE_SIZE else None
        ),
    )


async def get_detail(session: AsyncSession, user: User, generation_id: UUID) -> GenerationDetail:
    row = await _get(session, user.id, generation_id)
    if row is None:
        raise _not_found()
    return _detail(row)


async def _get_ready(session: AsyncSession, user: User, generation_id: UUID) -> AiGeneration:
    """O rascunho pronto, travado (404 e 409)."""
    row = await _get(session, user.id, generation_id, lock=True)
    if row is None:
        raise _not_found()
    if row.status != "ready":
        detail = ALREADY_SAVED if row.status == "saved" else NOT_READY
        raise HTTPException(status.HTTP_409_CONFLICT, detail)
    return row


async def edit(
    session: AsyncSession, user: User, generation_id: UUID, result: dict
) -> GenerationDetail:
    """Troca o resultado inteiro, com a mesma validação da resposta do modelo."""
    row = await _get_ready(session, user, generation_id)
    try:
        row.result = validate_output(row.kind, result)
    except InvalidOutput as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            {"code": "invalid_result", "errors": exc.errors},
        ) from None
    await session.flush()
    return _detail(row)


async def remove(session: AsyncSession, user: User, generation_id: UUID) -> None:
    """Apaga a geração (o que já foi salvo na biblioteca fica). Em `running`, só cancela e limpa
    o texto do aluno: o trabalho em curso descarta o resultado e acerta a cota."""
    row = await _get(session, user.id, generation_id, lock=True)
    if row is None:
        raise _not_found()
    if row.status == "running":
        row.status = "cancelled"
        row.source = {}
        row.finished_at = clock.utcnow()
        await session.flush()
        return
    if row.status == "queued":
        await session.execute(
            update(Job)
            .where(
                Job.user_id == user.id,
                Job.kind == JOB_KIND,
                Job.status == "queued",
                Job.payload["generation_id"].astext == str(row.id),
            )
            .values(status="cancelled", finished_at=clock.utcnow())
        )
        reservation = await _reservation(session, row)
        if reservation is not None:
            await quota.release(session, reservation)
    await _forget_usage_ref(session, [row.id])
    await session.execute(delete(AiGeneration).where(AiGeneration.id == row.id))


# --- salvar --------------------------------------------------------------------------------

_ITEMS_TITLES = {"exercises": "Exercícios", "simulado": "Simulado"}


async def _material_content(session: AsyncSession, row: AiGeneration) -> tuple[str, str, str]:
    """`(kind, título padrão, corpo)` do material. Questão gerada nunca vira linha de
    `questions`: fica só no corpo do material, fora de estatística, revisão e sequência."""
    if row.kind in _ITEMS_TITLES:
        name = None
        if row.topic_id is not None:
            name = await session.scalar(select(Topic.name).where(Topic.id == row.topic_id))
        name = name or await session.scalar(
            select(Subject.name).where(Subject.id == row.subject_id)
        )
        title = f"{_ITEMS_TITLES[row.kind]}: {name}"
        return "exercises", title, json.dumps(row.result, ensure_ascii=False)
    if row.kind == "mindmap":
        title = row.result["root"]["label"]
        return "mindmap", title, json.dumps(row.result, ensure_ascii=False)
    document = OUTPUT_MODELS[row.kind].model_validate(row.result)
    return "note", document.title, document.as_note()


async def save(
    session: AsyncSession, user: User, generation_id: UUID, body: SaveToSubjectIn
) -> GenerationSavedOut:
    """Leva o rascunho para a biblioteca da matéria, uma vez só (409 depois). A trava da geração
    faz dois envios simultâneos virarem um 200 e um 409."""
    row = await _get_ready(session, user, generation_id)
    await get_visible_subject(session, user, body.subject_id)
    materials: list[Material] = []
    cards: list[Flashcard] = []
    if row.kind == "flashcards":
        cards = [
            Flashcard(
                user_id=user.id,
                subject_id=body.subject_id,
                front=card["front"],
                back=card["back"],
                ai_generated=True,
            )
            for card in row.result["cards"]
        ]
    else:
        kind, title, text = await _material_content(session, row)
        materials = [
            Material(
                user_id=user.id,
                subject_id=body.subject_id,
                kind=kind,
                title=(body.title or title)[:TITLE_MAX],
                body=text,
                origin="ai",
                source_label=AI_LABEL,
                ai_generated=True,
            )
        ]
    session.add_all([*materials, *cards])
    await session.flush()
    for material in materials:
        await session.refresh(material)  # a data vem do banco
    row.status = "saved"
    row.saved_material_ids = [str(material.id) for material in materials]
    await session.flush()
    return GenerationSavedOut(
        materials=[MaterialOut.model_validate(material) for material in materials],
        flashcards=len(cards),
    )


# --- manutenção ----------------------------------------------------------------------------


async def close_lost(session: AsyncSession, storage: Storage, now: datetime) -> None:
    """Fecha a geração cujo trabalho não existe mais na fila (o worker morreu em todas as
    tentativas): sem isto ela ficaria `running` para sempre."""
    alive = exists().where(
        Job.user_id == AiGeneration.user_id,
        Job.kind == JOB_KIND,
        Job.status.in_(_ACTIVE),
        Job.payload["generation_id"].astext == cast(AiGeneration.id, String),
    )
    lost = await session.scalars(
        select(AiGeneration)
        .where(AiGeneration.status.in_(_ACTIVE), ~alive)
        .with_for_update(skip_locked=True)
    )
    for row in list(lost):
        row.status, row.error_code, row.finished_at = "failed", "internal_error", now
        reservation = await _reservation(session, row)
        if reservation is not None:
            await quota.release(session, reservation)


async def purge_expired(session: AsyncSession, storage: Storage, now: datetime) -> None:
    """Apaga os rascunhos vencidos (30 dias). O que foi salvo fica, e o uso perde só o vínculo."""
    ids = list(
        await session.scalars(
            delete(AiGeneration)
            .where(
                AiGeneration.expires_at <= now,
                AiGeneration.status.in_(("ready", "failed", "cancelled")),
            )
            .returning(AiGeneration.id)
        )
    )
    if ids:
        await _forget_usage_ref(session, ids)
