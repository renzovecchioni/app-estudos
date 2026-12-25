"""Fila de trabalhos em segundo plano: tabela `jobs` e as operacoes da fila.

Cada funcao so faz `flush`: quem chama controla a transacao (o `SessionDep` confirma antes da
resposta; o worker confirma em `estudos.worker.run_once`).

**Os handlers precisam ser idempotentes.** `recover_stale` devolve a fila um trabalho cujo worker
morreu, e esse worker pode ter terminado os efeitos antes de morrer: a reexecucao nao pode duplicar
material, mensagem nem cobranca (confira o estado no inicio e grave resultado e acerto de cota na
mesma transacao).
"""

from collections.abc import Awaitable, Callable, Sequence
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    SmallInteger,
    String,
    func,
    select,
    update,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from estudos.core.db import Base, CreatedAtMixin, IdMixin

JOB_STATUSES = "('queued','running','done','failed','cancelled')"
BACKOFF_BASE = timedelta(seconds=30)  # espera = 30 s x 2^(tentativas - 1)
STALE_AFTER = timedelta(minutes=15)  # `running` ha mais que isso: o worker morreu
MAX_ERROR_CHARS = 500


class Job(IdMixin, CreatedAtMixin, Base):
    """Trabalho assincrono de um usuario; o `claim` usa `FOR UPDATE SKIP LOCKED`."""

    __tablename__ = "jobs"
    __table_args__ = (
        CheckConstraint(f"status IN {JOB_STATUSES}", name="ck_jobs_status"),
        Index("ix_jobs_claim", "status", "run_after"),
        Index("ix_jobs_user_status", "user_id", "status"),
    )

    kind: Mapped[str] = mapped_column(String(40))
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    payload: Mapped[dict] = mapped_column(JSONB)
    status: Mapped[str] = mapped_column(String(9), server_default="queued")
    attempts: Mapped[int] = mapped_column(SmallInteger, server_default="0")
    max_attempts: Mapped[int] = mapped_column(SmallInteger, server_default="3")
    run_after: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    locked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    locked_by: Mapped[str | None] = mapped_column(String(80))
    last_error: Mapped[str | None] = mapped_column(String(500))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class NonRetryable(Exception):
    """O handler levanta isto para marcar o trabalho como `failed` sem nova tentativa."""


JOB_HANDLERS: dict[str, Callable[[AsyncSession, Job], Awaitable[None]]] = {}


def register(kind: str):
    """Decorador: registra o handler de um tipo de trabalho (um so por tipo)."""

    def decorator(fn: Callable[[AsyncSession, Job], Awaitable[None]]):
        if kind in JOB_HANDLERS:
            raise ValueError(f"ja existe handler para o trabalho {kind!r}")
        JOB_HANDLERS[kind] = fn
        return fn

    return decorator


async def enqueue(
    session: AsyncSession,
    kind: str,
    user_id: UUID,
    payload: dict,
    *,
    run_after: datetime | None = None,
) -> Job:
    job = Job(kind=kind, user_id=user_id, payload=payload, run_after=run_after or datetime.now(UTC))
    session.add(job)
    await session.flush()
    return job


async def claim(
    session: AsyncSession, kinds: Sequence[str] | None, worker_id: str, now: datetime
) -> Job | None:
    """Pega o trabalho pronto mais antigo (`None` em `kinds` = qualquer tipo).

    `FOR UPDATE SKIP LOCKED`: dois workers nunca recebem o mesmo, e nenhum espera o outro. A trava
    dura ate o commit de quem chamou, entao o worker confirma logo, antes de rodar o handler.
    """
    query = select(Job).where(Job.status == "queued", Job.run_after <= now)
    if kinds is not None:
        query = query.where(Job.kind.in_(list(kinds)))
    query = query.order_by(Job.run_after, Job.created_at).limit(1)
    job = await session.scalar(query.with_for_update(skip_locked=True))
    if job is None:
        return None
    job.status = "running"
    job.locked_at = now
    job.locked_by = worker_id
    job.attempts += 1
    await session.flush()
    return job


def _finish(job: Job, status: str, now: datetime) -> None:
    job.status = status
    job.finished_at = now
    job.locked_at = None
    job.locked_by = None


async def complete(session: AsyncSession, job: Job, *, now: datetime | None = None) -> None:
    _finish(job, "done", now or datetime.now(UTC))
    await session.flush()


async def fail(
    session: AsyncSession,
    job: Job,
    error: str,
    *,
    retry: bool,
    now: datetime | None = None,
) -> None:
    """Registra o erro; com `retry` e tentativas sobrando, volta para a fila com espera."""
    now = now or datetime.now(UTC)
    job.last_error = error[:MAX_ERROR_CHARS]
    if retry and job.attempts < job.max_attempts:
        job.status = "queued"
        job.run_after = now + BACKOFF_BASE * 2 ** (job.attempts - 1)
        job.locked_at = None
        job.locked_by = None
    else:
        _finish(job, "failed", now)
    await session.flush()


async def recover_stale(
    session: AsyncSession, now: datetime, older_than: timedelta = STALE_AFTER
) -> int:
    """Devolve a fila os `running` antigos (worker morto); sem tentativas, marca `failed`.

    Devolve quantos trabalhos foram tratados.
    """
    limit = now - older_than
    stale = Job.status == "running"
    old = Job.locked_at < limit
    requeued = await session.execute(
        update(Job)
        .where(stale, old, Job.attempts < Job.max_attempts)
        .values(status="queued", run_after=now, locked_at=None, locked_by=None)
    )
    exhausted = await session.execute(
        update(Job)
        .where(stale, old, Job.attempts >= Job.max_attempts)
        .values(
            status="failed",
            last_error="WorkerLost",
            finished_at=now,
            locked_at=None,
            locked_by=None,
        )
    )
    return requeued.rowcount + exhausted.rowcount
