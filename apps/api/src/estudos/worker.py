"""Worker da fila de trabalhos: `python -m estudos.worker`.

Um processo separado da API. `run_once` pega um trabalho, roda o handler e registra o resultado em
**tres transacoes curtas**, entao nenhuma trava de linha fica presa enquanto o handler (que pode
chamar o provedor de IA) trabalha. SIGTERM e SIGINT terminam depois do trabalho em curso.
"""

import asyncio
import logging
import os
import signal
import socket
from collections.abc import Callable
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from estudos import models  # noqa: F401  (carrega todas as tabelas: as FKs de `jobs` as exigem)
from estudos.core.db import SessionLocal
from estudos.core.jobs import JOB_HANDLERS, Job, NonRetryable, claim, complete, fail, recover_stale
from estudos.core.storage import Storage, get_storage
from estudos.modules.ai import handlers as ai_handlers  # noqa: F401  (registra os handlers)
from estudos.modules.ai.providers.base import _ProviderFailure

logger = logging.getLogger(__name__)

IDLE_SLEEP = 2  # segundos de espera com a fila vazia
MAINTENANCE_INTERVAL = 300  # segundos entre `recover_stale` e a manutencao da IA
ERROR_MESSAGE_CHARS = 200

SessionFactory = Callable[[], AsyncSession]


def _describe(exc: BaseException) -> str:
    """O que vai para `last_error`: a classe sempre; a mensagem so de erro com texto fixo.

    `NonRetryable` e os erros do provedor (`_ProviderFailure` e subclasses, que nao aceitam texto
    livre) trazem mensagem escrita por nos. Qualquer outra excecao (SQL, asyncpg, ValueError...)
    pode citar parametros e texto do usuario na mensagem, entao so a classe e gravada.
    """
    name = type(exc).__name__
    if isinstance(exc, NonRetryable | _ProviderFailure):
        return f"{name}: {str(exc)[:ERROR_MESSAGE_CHARS]}"
    return name


async def _finish_running(
    session_factory: SessionFactory,
    job_id: UUID,
    worker_id: str,
    finish: Callable[[AsyncSession, Job], object],
) -> None:
    """Terceira transacao: so mexe no trabalho se ele ainda e deste worker e segue `running`."""
    async with session_factory() as session:
        job = await session.get(Job, job_id)
        if job is None or job.status != "running" or job.locked_by != worker_id:
            logger.warning("trabalho %s mudou durante a execucao; resultado descartado", job_id)
            return
        await finish(session, job)
        await session.commit()


async def run_once(
    session_factory: SessionFactory, worker_id: str, now: datetime | None = None
) -> bool:
    """Roda um trabalho; `False` se a fila estava vazia. Erro do handler nunca sobe."""

    def clock() -> datetime:
        return now or datetime.now(UTC)

    async with session_factory() as session:
        job = await claim(session, None, worker_id, clock())
        await session.commit()
        if job is None:
            return False
        job_id, kind = job.id, job.kind

    handler = JOB_HANDLERS.get(kind)
    error: Exception | None = None
    if handler is None:
        error = NonRetryable(kind)
        error_text = f"UnknownKind: {kind}"
    else:
        try:
            async with session_factory() as session:
                await handler(session, await session.get_one(Job, job_id))
                await session.commit()
        except Exception as exc:
            error, error_text = exc, _describe(exc)

    if error is None:
        await _finish_running(
            session_factory, job_id, worker_id, lambda s, j: complete(s, j, now=clock())
        )
        logger.info("trabalho %s (%s) concluido", job_id, kind)
        return True

    retry = not isinstance(error, NonRetryable)
    await _finish_running(
        session_factory,
        job_id,
        worker_id,
        lambda s, j: fail(s, j, error_text, retry=retry, now=clock()),
    )
    logger.error(
        "trabalho %s (%s) falhou: %s%s",
        job_id,
        kind,
        type(error).__name__,
        "" if retry else " (sem nova tentativa)",
    )
    return True


async def _sleep_or_stop(stop: asyncio.Event, seconds: float) -> None:
    try:
        await asyncio.wait_for(stop.wait(), timeout=seconds)
    except TimeoutError:
        pass


async def _maintain(session_factory: SessionFactory, storage: Storage) -> None:
    now = datetime.now(UTC)
    async with session_factory() as session:
        recovered = await recover_stale(session, now)
        await session.commit()
        if recovered:
            logger.warning("%d trabalho(s) parado(s) tratado(s)", recovered)
        await ai_handlers.run_maintenance(session, storage, now)


async def run_loop(
    session_factory: SessionFactory, worker_id: str, stop: asyncio.Event, storage: Storage | None
) -> None:
    """Laco principal; termina quando `stop` e acionado, depois do trabalho em curso."""
    loop = asyncio.get_running_loop()
    next_maintenance = loop.time()
    while not stop.is_set():
        try:
            if loop.time() >= next_maintenance:
                next_maintenance = loop.time() + MAINTENANCE_INTERVAL
                await _maintain(session_factory, storage)
            if await run_once(session_factory, worker_id):
                continue
        except Exception as exc:  # banco fora do ar etc.: registra a classe e tenta de novo
            logger.error("iteracao do worker falhou: %s", type(exc).__name__)
        await _sleep_or_stop(stop, IDLE_SLEEP)


async def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    worker_id = f"{socket.gethostname()}:{os.getpid()}"
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, stop.set)
    logger.info("worker %s iniciado", worker_id)
    await run_loop(SessionLocal, worker_id, stop, get_storage())
    logger.info("worker %s encerrado", worker_id)


if __name__ == "__main__":
    asyncio.run(main())
