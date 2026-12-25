"""Registro dos handlers de trabalho e das tarefas de manutencao da IA.

Os handlers de trabalho (`@register("<tipo>")` de `estudos.core.jobs`) entram aqui nas tarefas que
os criam (geracao, transcricao, resumo). Este modulo e importado pelo worker, entao importa-lo e o
que registra tudo.
"""

import logging
from collections.abc import Awaitable, Callable
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.config import get_settings
from estudos.core.jobs import Job, register
from estudos.core.storage import Storage, get_storage
from estudos.modules.ai import generation, recordings, retention, summarize, transcription
from estudos.modules.ai.providers.base import LLMProvider, Transcriber
from estudos.modules.ai.providers.registry import get_llm_provider, get_transcriber_provider

logger = logging.getLogger(__name__)

MaintenanceFn = Callable[[AsyncSession, Storage, datetime], Awaitable[object]]
_MAINTENANCE: list[MaintenanceFn] = []


def register_maintenance(fn: MaintenanceFn) -> MaintenanceFn:
    """Registra uma tarefa periodica (o worker chama a cada 5 minutos)."""
    _MAINTENANCE.append(fn)
    return fn


async def run_maintenance(session: AsyncSession, storage: Storage, now: datetime) -> None:
    """Roda cada tarefa registrada, confirmando ao fim de cada uma.

    Uma tarefa que falha e desfeita (rollback) e so a classe do erro vai para o log; as demais
    continuam, e o worker nunca cai por causa de manutencao.
    """
    for fn in list(_MAINTENANCE):
        try:
            await fn(session, storage, now)
            await session.commit()
        except Exception as exc:
            await session.rollback()
            logger.error("manutencao %s falhou: %s", fn.__name__, type(exc).__name__)


# --- geracao de material -------------------------------------------------------------------


def generation_llm() -> LLMProvider:
    """Provedor com o prazo maior da geracao (instancia propria, com o seu limite de vagas)."""
    settings = get_settings()
    timeout = max(settings.ai_call_timeout_seconds, generation.CALL_TIMEOUT_SECONDS)
    return get_llm_provider(settings.model_copy(update={"ai_call_timeout_seconds": timeout}))


@register(generation.JOB_KIND)
async def handle_generation(session: AsyncSession, job: Job) -> None:
    await generation.run_job(session, job, generation_llm, get_storage())


register_maintenance(generation.close_lost)


# --- transcricao de aula -------------------------------------------------------------------


def transcription_provider() -> Transcriber:
    return get_transcriber_provider(get_settings())


@register(recordings.JOB_KIND)
async def handle_transcription(session: AsyncSession, job: Job) -> None:
    await transcription.run_job(session, job, transcription_provider, get_storage())


register_maintenance(transcription.close_lost)


# --- resumo de aula ------------------------------------------------------------------------


@register(recordings.SUMMARY_JOB_KIND)
async def handle_summary(session: AsyncSession, job: Job) -> None:
    # Mesmo provedor da geracao: o resumo de uma aula longa tambem passa do prazo do Tutor.
    await summarize.run_job(session, job, generation_llm)


# --- retencao ------------------------------------------------------------------------------

# Depois das duas `close_lost`: o trabalho perdido primeiro fecha o recurso, com o uso parcial, e so
# entao ele pode vencer. Inclui os rascunhos de `generation.purge_expired`.
register_maintenance(retention.purge_expired)
