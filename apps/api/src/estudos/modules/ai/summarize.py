"""Resumo da aula: o trabalho `ai.summarize` (worker), a revisão do aluno e o "salvar".

O trabalho segue a ordem da geração de material:
1. relê dono, estado e consentimento, guarda qual é a reserva, monta o pedido e solta a conexão
   (`_begin`);
2. chama o provedor, com prazo máximo e no máximo um reparo do JSON (`llm_calls.produce`);
3. em uma transação nova grava resumo, estado e acerto da cota (`_finish`). O commit dela é do
   worker, que antes confere se o trabalho ainda é dele.

A gravação tem UMA reserva, aberta desde a transcrição: aqui entram os tokens e ela é fechada. Se o
resumo falha, os minutos já transcritos continuam contando, e o áudio e a transcrição ficam para o
aluno tentar de novo. O reparo tem reserva própria.

Reexecutar é seguro: só `summarizing` é processada, e uma reserva só é fechada uma vez.
Ordem das travas: gravação, uso de IA. Nenhum conteúdo vai para log.
"""

import logging
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.jobs import Job, NonRetryable
from estudos.modules.ai import consent, quota
from estudos.modules.ai.context import TRUNCATION_NOTE
from estudos.modules.ai.generation import CALL_DEADLINE_SECONDS
from estudos.modules.ai.generation_schemas import (
    MAX_DOCUMENT_CHARS,
    read_object,
    validate_model,
)
from estudos.modules.ai.llm_calls import Charge, Gone, Stop, produce, user_message
from estudos.modules.ai.models import (
    SAVES_PK,
    AiPreference,
    AiUsage,
    Recording,
    RecordingSave,
    RecordingSegment,
)
from estudos.modules.ai.prompts import (
    LABEL_LESSON,
    LABEL_PREFERENCES,
    recording_system,
    wrap_material,
)
from estudos.modules.ai.providers.base import LLMProvider, LLMRequest, ProviderUnavailable
from estudos.modules.ai.recording_schemas import (
    MAX_FLASHCARDS,
    MAX_ITEMS,
    SUMMARY_MAX_TOKENS,
    LessonOutput,
    Part,
)
from estudos.modules.ai.recordings import (
    USAGE_REF,
    close_reservation,
    find_locked,
    find_reservation,
    get_owned,
)
from estudos.modules.ai.schemas import GenerationSavedOut, RecordingSaveIn
from estudos.modules.ai.sharing import AI_LABEL, FOREIGN_KEY_VIOLATION
from estudos.modules.ai.tiers import tier_for
from estudos.modules.materials.models import Flashcard, Material
from estudos.modules.materials.schemas import MaterialOut
from estudos.modules.subjects.service import get_visible_subject, subject_not_found
from estudos.modules.users.models import User

log = logging.getLogger(__name__)

TASK = "recording_summary"
# Teto da transcrição enviada: fala rápida por 120 minutos, o mesmo valor com que o envio do áudio
# estima os tokens. O que passar fica de fora e a saída diz isso (`truncated`).
MAX_TRANSCRIPT_CHARS = 120_000

LABEL_TRANSCRIPT = "transcrição da aula e notas do aluno"
NOT_READY = "O resumo desta gravação ainda não está pronto"
ALREADY_SAVED = "Esta gravação já foi salva nesta matéria"
_LISTS = ("concepts", "formulas", "examples", "important_points", "review_questions")

ProviderFactory = Callable[[], LLMProvider]


# --- pedido ao modelo ----------------------------------------------------------------------


def _one_line(text: str) -> str:
    """Sem quebra de linha: um texto não pode abrir uma linha que pareça outro trecho."""
    return " ".join(text.split())


def _segment_line(segment: RecordingSegment) -> str:
    mark = "[?] " if segment.low_confidence else ""
    return f"[{segment.idx}] {mark}{_one_line(segment.text)}"


def fit_segments(segments: Sequence[RecordingSegment]) -> Sequence[RecordingSegment]:
    """Os primeiros trechos, inteiros, que cabem no teto (sempre ao menos um)."""
    total = 0
    for count, segment in enumerate(segments):
        total += len(_segment_line(segment)) + 1
        if total > MAX_TRANSCRIPT_CHARS:
            return segments[: max(count, 1)]
    return segments


def build_request(
    recording: Recording,
    segments: Sequence[RecordingSegment],
    notes: Sequence[dict],
    preferences: AiPreference | None,
) -> LLMRequest:
    """O pedido do resumo: trechos numerados e notas do aluno, juntos na ordem do tempo."""
    sent = fit_segments(segments)
    events = [(segment.start_ms, _segment_line(segment)) for segment in sent]
    for note in notes:
        minutes, seconds = divmod(note["t_ms"] // 1000, 60)
        line = f"[nota do aluno {minutes:02d}:{seconds:02d}] {_one_line(note['text'])}"
        events.append((note["t_ms"], line))
    lines = [line for _, line in sorted(events, key=lambda event: event[0])]
    if len(sent) < len(segments):
        lines.append(TRUNCATION_NOTE)
    blocks = [
        wrap_material(LABEL_LESSON, recording.title),
        wrap_material(LABEL_TRANSCRIPT, "\n".join(lines)),
    ]
    if preferences is not None and preferences.notes:
        blocks.append(wrap_material(LABEL_PREFERENCES, preferences.notes))
    return LLMRequest(
        task=TASK,
        tier=tier_for(TASK),
        system=recording_system(preferences),
        messages=[user_message("\n\n".join(blocks))],
        max_tokens=SUMMARY_MAX_TOKENS,
    )


# --- saída ---------------------------------------------------------------------------------


def _drop_unknown_refs(output: dict, known: set[int]) -> list[dict]:
    """Tira as citações de trechos que não existem e devolve todos os itens."""
    items = [output["summary"], *output["flashcards"]]
    items += [item for name in _LISTS for item in output[name]]
    for item in items:
        item["refs"] = sorted(known.intersection(item["refs"]))
    return items


def parse_summary(raw: str, segments: Sequence[RecordingSegment]) -> dict:
    """A resposta do modelo, limpa. `segments`: os trechos que ele recebeu.

    Itens além do teto são descartados: não vale pagar um reparo por excesso. Pede conferência o
    item que só cita trechos incertos e o que não cita nenhum trecho válido.
    """
    data = read_object(raw)
    if isinstance(data, dict):
        limits = dict.fromkeys(_LISTS, MAX_ITEMS) | {"flashcards": MAX_FLASHCARDS}
        for name, limit in limits.items():
            if isinstance(data.get(name), list):
                data[name] = data[name][:limit]
    output = validate_model(LessonOutput, data)
    low = {segment.idx: segment.low_confidence for segment in segments}
    for item in _drop_unknown_refs(output, set(low)):
        if all(low[ref] for ref in item["refs"]):
            item["needs_review"] = True
    return output


# --- trabalho ------------------------------------------------------------------------------


@dataclass
class _Run:
    """O que a execução precisa depois de soltar a conexão. A reserva é guardada aqui porque
    apagar a gravação apaga também o vínculo com ela."""

    recording_id: UUID
    user_id: UUID
    charges: list[Charge] = field(default_factory=list)


async def _begin(session: AsyncSession, job: Job) -> _Run | None:
    """Relê dono e estado e guarda a reserva, com commit. `None`: não há o que fazer."""
    try:
        recording_id = UUID(str(job.payload.get("recording_id")))
    except ValueError:
        raise NonRetryable("trabalho sem gravação válida") from None
    row = await find_locked(session, job.user_id, recording_id)
    if row is None:
        # Apagada antes de começar: a reserva que sobrar é fechada por `transcription.close_lost`.
        raise NonRetryable("gravação inexistente")
    if row.status != "summarizing":
        return None  # uma execução anterior já fechou tudo
    usage = await find_reservation(session, row)
    if usage is None:
        raise NonRetryable("gravação sem reserva de cota")
    row.usage_id = usage.id
    await quota.release_repairs(session, USAGE_REF, row.id)
    reservation = quota.Reservation(usage.id, usage.kind, usage.tier)
    run = _Run(row.id, row.user_id, [Charge(reservation)])
    await session.commit()
    return run


async def _load(session: AsyncSession, run: _Run) -> tuple[Recording, User]:
    """A gravação e o dono, se ela segue em resumo e o consentimento de IA está ativo."""
    row = await session.scalar(
        select(Recording)
        .where(
            Recording.id == run.recording_id,
            Recording.user_id == run.user_id,
            Recording.status == "summarizing",
        )
        .execution_options(populate_existing=True)
    )
    user = await session.get(User, run.user_id)
    if row is None or user is None:
        raise Gone
    if not consent.is_active(await consent.get_row(session, user.id)):
        raise Stop("consent_required")
    return row, user


async def _segments(session: AsyncSession, recording_id: UUID) -> list[RecordingSegment]:
    query = select(RecordingSegment).where(RecordingSegment.recording_id == recording_id)
    return list(await session.scalars(query.order_by(RecordingSegment.idx)))


async def _summarize(session: AsyncSession, provider_factory: ProviderFactory, run: _Run) -> dict:
    row, _ = await _load(session, run)
    segments = await _segments(session, run.recording_id)
    request = build_request(row, segments, row.notes, await session.get(AiPreference, run.user_id))
    sent = fit_segments(segments)
    truncated = len(sent) < len(segments)
    await session.commit()
    session.expunge_all()  # sem conexão durante a chamada; depois dela, tudo é relido

    async def load_user() -> User:
        return (await _load(session, run))[1]

    try:
        provider = provider_factory()
    except ProviderUnavailable:
        raise Stop("unavailable") from None
    output = await produce(
        session,
        provider,
        request,
        run.charges,
        model=LessonOutput,
        parse=lambda raw: parse_summary(raw, sent),
        load_user=load_user,
        ref=(USAGE_REF, run.recording_id),
        deadline=CALL_DEADLINE_SECONDS,
    )
    return output | {"truncated": truncated}


async def _settle(session: AsyncSession, charge: Charge) -> None:
    """Fecha a reserva da gravação. Os minutos da transcrição contam mesmo sem resumo."""
    if charge.usage is not None:
        await quota.settle(
            session,
            charge.reservation,
            model=charge.usage.model,
            input_tokens=charge.usage.input_tokens,
            output_tokens=charge.usage.output_tokens,
        )
        return
    usage = await session.get(AiUsage, charge.reservation.usage_id, populate_existing=True)
    if usage is not None:
        await close_reservation(session, usage)


async def _finish(
    session: AsyncSession, run: _Run, *, output: dict | None = None, error: str | None = None
) -> None:
    """Grava o fim do resumo e acerta a cota na mesma transação, SEM commit (é do worker).

    Apagada ou já fechada por outra execução: a saída é descartada e conta só o que foi gasto.
    """
    row = await find_locked(session, run.user_id, run.recording_id)
    stored = False
    if row is None:
        await session.execute(
            update(AiUsage)
            .where(AiUsage.ref_type == USAGE_REF, AiUsage.ref_id == run.recording_id)
            .values(ref_id=None)
            .execution_options(synchronize_session=False)
        )
    elif row.status == "summarizing":
        stored = output is not None
        row.status = "ready" if stored else "failed"
        row.output, row.error_code = output, error
    main, *repairs = run.charges
    await _settle(session, main)
    for repair in repairs:
        if stored:
            await _settle(session, repair)
        else:
            await quota.settle_failed(session, repair.reservation, usage=repair.usage)
    await session.flush()


async def run_job(session: AsyncSession, job: Job, provider_factory: ProviderFactory) -> None:
    last_attempt = job.attempts >= job.max_attempts
    run = await _begin(session, job)
    if run is None:
        return
    try:
        output = await _summarize(session, provider_factory, run)
        await _finish(session, run, output=output)
    except Gone:
        await session.rollback()
        await _finish(session, run)
    except Stop as stop:
        await session.rollback()
        await _finish(session, run, error=stop.code)
    except Exception as exc:
        await session.rollback()
        if not last_attempt and all(charge.usage is None for charge in run.charges):
            raise  # nada foi pago: o trabalho volta à fila, e a reserva continua valendo
        log.error("resumo falhou: id=%s erro=%s", run.recording_id, type(exc).__name__)
        await _finish(session, run, error="internal_error")


# --- revisão -------------------------------------------------------------------------------


async def _get_ready(session: AsyncSession, user: User, recording_id: UUID) -> Recording:
    """A gravação pronta, travada (404 e 409)."""
    row = await get_owned(session, user, recording_id, lock=True)
    if row.status != "ready" or row.output is None:
        raise HTTPException(status.HTTP_409_CONFLICT, NOT_READY)
    return row


async def edit_output(
    session: AsyncSession, user: User, recording_id: UUID, body: LessonOutput
) -> Recording:
    """Troca o resumo inteiro. Vale o `needs_review` do aluno; `truncated` não muda."""
    row = await _get_ready(session, user, recording_id)
    output = body.model_dump()
    known = select(RecordingSegment.idx).where(RecordingSegment.recording_id == row.id)
    _drop_unknown_refs(output, set(await session.scalars(known)))
    row.output = output | {"truncated": row.output["truncated"]}
    await session.flush()
    return row


# --- salvar --------------------------------------------------------------------------------

_TITLES: dict[Part, str] = {
    "summary": "Resumo",
    "concepts": "Conceitos",
    "formulas": "Fórmulas",
    "examples": "Exemplos",
    "important_points": "Pontos importantes",
    "review_questions": "Perguntas de revisão",
    "transcript": "Transcrição",
}
_TRUNCATED_NOTE = "Observação: a aula é longa, e este resumo cobre só a parte inicial dela."
_TRANSCRIPT_LABEL = "Transcrição de aula"


def _marked(item: dict, text: str) -> str:
    """A dúvida acompanha o texto: fora da gravação não há mais `needs_review`."""
    return f"[conferir] {text}" if item["needs_review"] else text


def _section_note(output: dict, part: Part) -> str:
    """O corpo da nota de uma seção; vazio se ela não tem itens."""
    if part == "summary":
        text = _marked(output["summary"], output["summary"]["text"])
        return f"{text}\n\n{_TRUNCATED_NOTE}" if output["truncated"] else text
    return "\n".join(f"- {_marked(item, item['text'])}" for item in output[part])


def _transcript_notes(segments: Sequence[RecordingSegment]) -> list[str]:
    """A transcrição em notas do tamanho máximo de uma nota, sem perder nada."""
    notes: list[str] = []
    for segment in segments:
        line = f"[?] {segment.text}" if segment.low_confidence else segment.text
        for start in range(0, len(line), MAX_DOCUMENT_CHARS):
            piece = line[start : start + MAX_DOCUMENT_CHARS]
            if notes and len(notes[-1]) + 1 + len(piece) <= MAX_DOCUMENT_CHARS:
                notes[-1] += f"\n{piece}"
            else:
                notes.append(piece)
    return notes


async def _get_savable(
    session: AsyncSession, user: User, recording_id: UUID, parts: Sequence[Part]
) -> tuple[Recording, list[RecordingSegment]]:
    """A gravação, travada, e os trechos se a transcrição foi pedida (404 e 409)."""
    row = await get_owned(session, user, recording_id, lock=True)
    segments = await _segments(session, row.id) if "transcript" in parts else []
    ready = row.status == "ready" and row.output is not None
    only_transcript = set(parts) == {"transcript"}
    if not ready and not (row.status == "failed" and only_transcript and segments):
        raise HTTPException(status.HTTP_409_CONFLICT, NOT_READY)
    return row, segments


async def _claim_save(session: AsyncSession, recording_id: UUID, subject_id: UUID) -> None:
    """Registra o salvamento; o segundo na mesma matéria é 409. Só a chave de `recording_saves`
    quer dizer "já salva". Referência que sumiu depois da conferência é o 404 de matéria
    inexistente, e qualquer outro erro de integridade sobe.

    Vem antes das notas: a partir daqui a matéria não pode mais ser apagada até o commit.
    """
    session.add(RecordingSave(recording_id=recording_id, subject_id=subject_id))
    try:
        await session.flush()
    except IntegrityError as exc:
        if getattr(exc.orig.__cause__, "constraint_name", None) == SAVES_PK:
            raise HTTPException(status.HTTP_409_CONFLICT, ALREADY_SAVED) from None
        if exc.orig.sqlstate == FOREIGN_KEY_VIOLATION:
            raise subject_not_found() from None
        raise


async def save(
    session: AsyncSession, user: User, recording_id: UUID, body: RecordingSaveIn
) -> GenerationSavedOut:
    """Leva as partes escolhidas para a matéria, uma vez só por matéria. Seção vazia é pulada.

    Da gravação que falhou só sai a transcrição, se ela existir: pode ser a única cópia da aula.
    """
    row, segments = await _get_savable(session, user, recording_id, body.parts)
    await get_visible_subject(session, user, body.subject_id)
    notes: list[tuple[str, str, bool]] = []  # título, corpo e se é texto da IA
    cards: list[Flashcard] = []
    for part in dict.fromkeys(body.parts):
        if part == "flashcards":
            cards = [
                Flashcard(
                    user_id=user.id,
                    subject_id=body.subject_id,
                    front=card["front"],
                    back=_marked(card, card["back"]),
                    ai_generated=True,
                )
                for card in row.output["flashcards"]
            ]
            continue
        title = f"{_TITLES[part]}: {row.title}"
        if part == "transcript":
            pages = _transcript_notes(segments)
            for number, page in enumerate(pages, start=1):
                suffix = f" ({number}/{len(pages)})" if len(pages) > 1 else ""
                notes.append((title + suffix, page, False))
        elif text := _section_note(row.output, part):
            notes.append((title, text, True))
    if not notes and not cards:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "As partes escolhidas estão vazias"
        )
    await _claim_save(session, row.id, body.subject_id)
    materials = [
        Material(
            user_id=user.id,
            subject_id=body.subject_id,
            kind="note",
            title=title,
            body=text,
            origin="recording",
            source_label=AI_LABEL if by_ai else _TRANSCRIPT_LABEL,
            ai_generated=by_ai,
        )
        for title, text, by_ai in notes
    ]
    session.add_all([*materials, *cards])
    await session.flush()
    for material in materials:
        await session.refresh(material)  # a data vem do banco
    return GenerationSavedOut(
        materials=[MaterialOut.model_validate(material) for material in materials],
        flashcards=len(cards),
    )
