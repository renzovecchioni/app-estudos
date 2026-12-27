"""Retenção e exclusão dos dados de IA: o que vence sozinho e o `DELETE /ai/data`.

O que o aluno já salvou na biblioteca ou publicou fica, com os arquivos que isso usa. `ai_usage`
também fica (só tokens, minutos, datas e modelo), sem apontar para o que foi apagado, e reserva
aberta com uso parcial é acertada, nunca devolvida.

Um trabalho RODANDO não é cancelado: o worker desfaria o acerto da cota junto com o resultado. Ele
encontra o recurso apagado, descarta o resultado e acerta o que gastou; se morrer antes, a
manutenção fecha a reserva.

Os bytes saem depois do commit e são melhor esforço: uma falha ali não ressuscita linhas, mas deixa
bytes órfãos (limite conhecido do ADR 0006; o `Storage` não lista chaves, então não há varredura).
Só ids e a classe do erro vão para log.

Ordem das travas: conversas, gerações, gravações, arquivos, trabalhos, uso de IA (cada grupo em
ordem fixa), a mesma das rotas e dos handlers.
"""

import logging
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import ColumnElement, String, and_, cast, delete, exists, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.jobs import Job
from estudos.core.storage import Storage
from estudos.modules.ai import generation, quota, recordings
from estudos.modules.ai.models import (
    AiConversation,
    AiGeneration,
    AiMessage,
    AiMessageFile,
    AiUsage,
    Recording,
)
from estudos.modules.files.models import File
from estudos.modules.files.service import discard_bytes, in_use
from estudos.modules.users import clock
from estudos.modules.users.models import User

log = logging.getLogger(__name__)

# Gravação cadastrada cujo áudio nunca foi enviado: a retenção escolhida conta a partir do envio,
# então sem isto ela ocuparia para sempre uma das vagas de gravação em aberto.
UNSENT_RECORDING_TTL = timedelta(days=7)

_JOB_KINDS = (generation.JOB_KIND, recordings.JOB_KIND, recordings.SUMMARY_JOB_KIND)
_GENERATION_ID = Job.payload["generation_id"].astext
_RECORDING_ID = Job.payload["recording_id"].astext


# --- o que vence ---------------------------------------------------------------------------


async def purge_expired(session: AsyncSession, storage: Storage, now: datetime) -> int:
    """Apaga rascunhos e gravações vencidos e fecha reservas abandonadas. FAZ COMMIT por etapa.

    Devolve quantos rascunhos, reservas e gravações foram tratados.
    """
    done = await generation.purge_expired(session, storage, now)
    await session.commit()
    done += await _close_stale_reservations(session, now)
    await session.commit()
    return done + await _purge_recordings(session, storage, now)


def _job_for_usage(*statuses: str) -> ColumnElement[bool]:
    """Existe trabalho de IA, em um destes estados, que ainda pode acertar a reserva. Sem `ref_id`
    (recurso apagado) não dá para saber qual é: vale qualquer trabalho de IA do usuário."""
    ref = cast(AiUsage.ref_id, String)
    return exists().where(
        Job.user_id == AiUsage.user_id,
        Job.kind.in_(_JOB_KINDS),
        Job.status.in_(statuses),
        or_(AiUsage.ref_id.is_(None), _GENERATION_ID == ref, _RECORDING_ID == ref),
    )


async def _close_stale_reservations(session: AsyncSession, now: datetime) -> int:
    """Fecha a reserva vencida e a de reparo que ficou de uma execução morta (o reparo só existe
    enquanto o trabalho roda). Com um trabalho vivo ela já não conta na cota, mas fica aberta."""
    stale = await session.scalars(
        select(AiUsage)
        .where(
            AiUsage.status == "reserved",
            or_(
                and_(
                    AiUsage.created_at < quota.oldest_open(now),
                    ~_job_for_usage("queued", "running"),
                ),
                and_(AiUsage.kind == "repair", ~_job_for_usage("running")),
            ),
        )
        .order_by(AiUsage.created_at, AiUsage.id)
        .with_for_update(skip_locked=True)
    )
    rows = list(stale)
    for usage in rows:
        await recordings.close_reservation(session, usage)
    return len(rows)


async def _purge_recordings(session: AsyncSession, storage: Storage, now: datetime) -> int:
    """Uma transação por gravação: a que falhar não segura as outras."""
    expired = or_(
        Recording.delete_after < now,
        and_(
            Recording.status == "created",
            Recording.delete_after.is_(None),
            Recording.created_at < now - UNSENT_RECORDING_TTL,
        ),
    )
    ids = list(await session.scalars(select(Recording.id).where(expired)))
    await session.commit()
    done = 0
    for recording_id in ids:
        try:
            row = await session.scalar(
                select(Recording)
                .where(Recording.id == recording_id, expired)  # o prazo pode ter mudado
                .with_for_update(skip_locked=True)
                .execution_options(populate_existing=True)
            )
            if row is None:
                continue
            key = await recordings.delete_row(session, row)
            await session.commit()
        except Exception as exc:
            await session.rollback()
            log.error(
                "gravacao vencida nao apagada: id=%s erro=%s", recording_id, type(exc).__name__
            )
            continue
        done += 1
        if key is not None:
            await discard_bytes(storage, key)
    return done


# --- apagar tudo ---------------------------------------------------------------------------


async def delete_all_ai_data(session: AsyncSession, storage: Storage, user: User) -> None:
    """Apaga tudo de IA do usuário, com arquivos e bytes. FAZ O COMMIT. Repetir não é erro.

    Preferências, consentimento, uso e o que foi salvo ou publicado ficam. O que outra requisição
    criar durante a exclusão fica inteiro, como se viesse depois dela.
    """
    conversation_ids = await _lock_ids(session, AiConversation, user.id)
    generation_ids = await _lock_ids(session, AiGeneration, user.id)
    recording_ids = await _lock_ids(session, Recording, user.id)

    file_ids = [
        *await session.scalars(
            select(AiMessageFile.file_id)
            .join(AiMessage, AiMessage.id == AiMessageFile.message_id)
            .where(AiMessage.conversation_id.in_(conversation_ids))
        ),
        *await session.scalars(
            select(Recording.audio_file_id).where(
                Recording.id.in_(recording_ids), Recording.audio_file_id.is_not(None)
            )
        ),
    ]
    await session.scalars(
        select(File.id).where(File.id.in_(file_ids)).order_by(File.id).with_for_update()
    )
    await _cancel_queued(session, user.id, [*generation_ids, *recording_ids])

    # Mensagens, vínculos com arquivos, trechos e `recording_saves` saem em cascata no banco.
    for model, ids in (
        (AiConversation, conversation_ids),
        (AiGeneration, generation_ids),
        (Recording, recording_ids),
    ):
        await session.execute(
            delete(model).where(model.id.in_(ids)).execution_options(synchronize_session=False)
        )
    keys = list(
        await session.scalars(
            delete(File)
            .where(File.id.in_(file_ids), File.owner_id == user.id, ~in_use())
            .returning(File.storage_key)
            .execution_options(synchronize_session=False)
        )
    )
    await _detach_usage(session, user.id)
    await session.commit()
    for key in keys:
        await discard_bytes(storage, key)


async def _lock_ids(
    session: AsyncSession, model: type[AiConversation | AiGeneration | Recording], user_id: UUID
) -> list[UUID]:
    query = select(model.id).where(model.user_id == user_id).order_by(model.id)
    return list(await session.scalars(query.with_for_update()))


async def _cancel_queued(session: AsyncSession, user_id: UUID, ref_ids: list[UUID]) -> None:
    refs = [str(id_) for id_ in ref_ids]
    await session.execute(
        update(Job)
        .where(
            Job.user_id == user_id,
            Job.kind.in_(_JOB_KINDS),
            Job.status == "queued",
            or_(_GENERATION_ID.in_(refs), _RECORDING_ID.in_(refs)),
        )
        .values(status="cancelled", finished_at=clock.utcnow())
        .execution_options(synchronize_session=False)
    )


async def _detach_usage(session: AsyncSession, user_id: UUID) -> None:
    """Tira do uso a referência ao que não existe mais e fecha o que ninguém mais vai acertar.

    A chamada do Tutor em andamento não tem trabalho na fila: a reserva `chat` mais nova que
    `quota.RESERVATION_TTL` fica aberta e contando, para apagar os dados não liberar cota em
    paralelo. Quem a fecha é a própria chamada ou, se ela morreu, a manutenção.
    """
    gone = AiUsage.ref_id.is_not(None) & ~or_(
        *(
            exists().where(model.id == AiUsage.ref_id)
            for model in (AiConversation, AiGeneration, Recording)
        )
    )
    unlinked = AiUsage.ref_id.is_(None) & (AiUsage.status == "reserved")
    rows = await session.execute(
        select(AiUsage, _job_for_usage("running"))
        .where(AiUsage.user_id == user_id, or_(gone, unlinked))
        .order_by(AiUsage.created_at, AiUsage.id)  # a ordem em que os handlers as acertam
        .with_for_update(of=AiUsage)
        .execution_options(populate_existing=True)
    )
    oldest_live_chat = clock.utcnow() - quota.RESERVATION_TTL
    for usage, running in rows.all():
        usage.ref_id = None
        if usage.status != "reserved":
            continue
        abandoned = usage.created_at < oldest_live_chat if usage.kind == "chat" else not running
        if abandoned:
            await recordings.close_reservation(session, usage)
    await session.flush()
