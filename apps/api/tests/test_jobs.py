"""Fila de trabalhos em tabela e laco do worker (sem subprocesso, sem sinais, sem rede)."""

import asyncio
import logging
import subprocess
import sys
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, text

from estudos import worker
from estudos.core import jobs as jobs_module
from estudos.core.db import SessionLocal
from estudos.core.jobs import (
    JOB_HANDLERS,
    Job,
    NonRetryable,
    claim,
    complete,
    enqueue,
    fail,
    recover_stale,
    register,
)
from estudos.modules.ai import handlers as ai_handlers
from estudos.modules.users.models import User

T0 = datetime(2026, 12, 24, 12, 0, tzinfo=UTC)


@pytest.fixture
def handlers():
    """Registro de handlers vazio durante o teste; o original volta depois."""
    saved = dict(JOB_HANDLERS)
    JOB_HANDLERS.clear()
    yield JOB_HANDLERS
    JOB_HANDLERS.clear()
    JOB_HANDLERS.update(saved)


@pytest.fixture
def maintenance():
    saved = list(ai_handlers._MAINTENANCE)
    ai_handlers._MAINTENANCE.clear()
    yield ai_handlers._MAINTENANCE
    ai_handlers._MAINTENANCE[:] = saved


@pytest.fixture
async def user_id():
    async with SessionLocal() as s:
        user = User(email="ana@example.com", password_hash="x")
        s.add(user)
        await s.commit()
        return user.id


async def _enqueue(user_id, kind="demo", *, run_after=None, payload=None) -> Job:
    async with SessionLocal() as s:
        job = await enqueue(s, kind, user_id, payload or {}, run_after=run_after or T0)
        await s.commit()
        return job


async def _get(job_id) -> Job:
    async with SessionLocal() as s:
        return await s.get(Job, job_id)


async def _claim(kinds, now=T0, worker_id="w1") -> Job | None:
    async with SessionLocal() as s:
        job = await claim(s, kinds, worker_id, now)
        await s.commit()
        return job


# --- enqueue / claim ---------------------------------------------------------------------


async def test_enqueue_creates_queued_job(user_id):
    job = await _enqueue(user_id, payload={"a": 1})
    row = await _get(job.id)
    assert (row.kind, row.status, row.attempts, row.payload) == ("demo", "queued", 0, {"a": 1})
    assert row.run_after == T0
    assert row.max_attempts == 3


async def test_enqueue_defaults_run_after_to_now(user_id):
    async with SessionLocal() as s:
        job = await enqueue(s, "demo", user_id, {})
        await s.commit()
    before = datetime.now(UTC)
    assert abs((job.run_after - before).total_seconds()) < 5


async def test_claim_marks_running_and_counts_attempt(user_id):
    job = await _enqueue(user_id)
    claimed = await _claim(["demo"], worker_id="host:1")
    assert claimed.id == job.id
    row = await _get(job.id)
    assert (row.status, row.attempts, row.locked_by, row.locked_at) == ("running", 1, "host:1", T0)


async def test_claim_skips_locked_and_future_jobs(user_id):
    future = await _enqueue(user_id, run_after=T0 + timedelta(seconds=1))
    other_kind = await _enqueue(user_id, kind="outro")
    ready = await _enqueue(user_id)
    async with SessionLocal() as holder, SessionLocal() as other:
        # `holder` trava a linha pronta e nao confirma: `other` nao pode esperar nem pegar a mesma.
        held = await claim(holder, ["demo"], "w1", T0)
        assert held.id == ready.id
        assert await asyncio.wait_for(claim(other, ["demo"], "w2", T0), timeout=5) is None
        await holder.commit()
    assert (await _get(future.id)).status == "queued"
    assert (await _get(other_kind.id)).status == "queued"


async def test_claim_orders_by_run_after(user_id):
    late = await _enqueue(user_id, run_after=T0 - timedelta(minutes=1))
    early = await _enqueue(user_id, run_after=T0 - timedelta(minutes=10))
    mid = await _enqueue(user_id, run_after=T0 - timedelta(minutes=5))
    order = [(await _claim(["demo"])).id for _ in range(3)]
    assert order == [early.id, mid.id, late.id]
    assert await _claim(["demo"]) is None


async def test_claim_with_no_kind_filter_takes_any_kind(user_id):
    job = await _enqueue(user_id, kind="qualquer")
    assert (await _claim(None)).id == job.id


async def test_two_workers_never_claim_the_same_job(user_id):
    one = await _enqueue(user_id)
    barrier = asyncio.Barrier(2)

    async def worker_claim(name):
        async with SessionLocal() as s:
            job = await claim(s, ["demo"], name, T0)
            # Os dois seguram a trava ao mesmo tempo: sem SKIP LOCKED o segundo ficaria esperando
            # o primeiro confirmar, e a barreira (com o prazo abaixo) denunciaria o bloqueio.
            await asyncio.wait_for(barrier.wait(), timeout=10)
            await s.commit()
            return job

    results = await asyncio.gather(worker_claim("w1"), worker_claim("w2"))
    claimed = [r for r in results if r is not None]
    assert [j.id for j in claimed] == [one.id]
    assert (await _get(one.id)).attempts == 1

    # Com dois trabalhos prontos, cada trabalhador fica com um diferente.
    a = await _enqueue(user_id)
    b = await _enqueue(user_id)
    barrier = asyncio.Barrier(2)
    results = await asyncio.gather(worker_claim("w1"), worker_claim("w2"))
    assert {r.id for r in results} == {a.id, b.id}


# --- complete / fail ---------------------------------------------------------------------


async def test_complete_marks_done(user_id):
    job = await _enqueue(user_id)
    await _claim(["demo"])
    async with SessionLocal() as s:
        row = await s.get(Job, job.id)
        await complete(s, row, now=T0 + timedelta(seconds=3))
        await s.commit()
    row = await _get(job.id)
    assert (row.status, row.finished_at, row.locked_by, row.locked_at) == (
        "done",
        T0 + timedelta(seconds=3),
        None,
        None,
    )


async def test_fail_with_retry_applies_backoff_and_then_gives_up(user_id):
    job = await _enqueue(user_id)
    expected = [timedelta(seconds=30), timedelta(seconds=60)]
    now = T0
    for attempt, wait in enumerate(expected, start=1):
        await _claim(["demo"], now=now)
        async with SessionLocal() as s:
            row = await s.get(Job, job.id)
            assert row.attempts == attempt
            await fail(s, row, "boom", retry=True, now=now)
            await s.commit()
        row = await _get(job.id)
        assert (row.status, row.run_after, row.locked_by) == ("queued", now + wait, None)
        assert row.last_error == "boom"
        now = row.run_after
    await _claim(["demo"], now=now)
    async with SessionLocal() as s:
        row = await s.get(Job, job.id)
        await fail(s, row, "boom", retry=True, now=now)
        await s.commit()
    row = await _get(job.id)
    assert (row.status, row.attempts, row.finished_at) == ("failed", 3, now)


async def test_fail_without_retry_fails_at_once(user_id):
    job = await _enqueue(user_id)
    await _claim(["demo"])
    async with SessionLocal() as s:
        row = await s.get(Job, job.id)
        await fail(s, row, "definitivo", retry=False, now=T0)
        await s.commit()
    row = await _get(job.id)
    assert (row.status, row.attempts, row.finished_at) == ("failed", 1, T0)


async def test_fail_truncates_last_error_to_500(user_id):
    job = await _enqueue(user_id)
    await _claim(["demo"])
    async with SessionLocal() as s:
        row = await s.get(Job, job.id)
        await fail(s, row, "e" * 2000, retry=False, now=T0)
        await s.commit()
    assert len((await _get(job.id)).last_error) == 500


# --- recover_stale -----------------------------------------------------------------------


async def test_recover_stale_requeues_running_jobs_older_than_15_minutes(user_id):
    stale = await _enqueue(user_id, run_after=T0 - timedelta(hours=1))
    fresh = await _enqueue(user_id, run_after=T0 - timedelta(hours=1))
    await _claim(["demo"], now=T0 - timedelta(minutes=16), worker_id="morto")
    await _claim(["demo"], now=T0 - timedelta(minutes=5), worker_id="vivo")
    async with SessionLocal() as s:
        assert await recover_stale(s, T0) == 1
        await s.commit()
    stale_row, fresh_row = await _get(stale.id), await _get(fresh.id)
    assert (stale_row.status, stale_row.locked_by, stale_row.locked_at) == ("queued", None, None)
    assert stale_row.run_after == T0
    assert (fresh_row.status, fresh_row.locked_by) == ("running", "vivo")


async def test_recover_stale_gives_up_when_attempts_are_exhausted(user_id):
    job = await _enqueue(user_id)
    async with SessionLocal() as s:
        row = await s.get(Job, job.id)
        row.status, row.attempts, row.locked_at = "running", 3, T0 - timedelta(hours=1)
        await s.commit()
    async with SessionLocal() as s:
        assert await recover_stale(s, T0) == 1
        await s.commit()
    row = await _get(job.id)
    assert (row.status, row.finished_at, row.last_error) == ("failed", T0, "WorkerLost")


async def test_recover_stale_honors_older_than(user_id):
    job = await _enqueue(user_id, run_after=T0 - timedelta(hours=1))
    await _claim(["demo"], now=T0 - timedelta(minutes=2))
    async with SessionLocal() as s:
        assert await recover_stale(s, T0) == 0
        assert await recover_stale(s, T0, older_than=timedelta(minutes=1)) == 1
        await s.commit()
    assert (await _get(job.id)).status == "queued"


# --- registry ----------------------------------------------------------------------------


async def test_register_rejects_duplicate_kind(handlers):
    @register("dup")
    async def first(session, job): ...

    with pytest.raises(ValueError, match="dup"):

        @register("dup")
        async def second(session, job): ...

    assert JOB_HANDLERS["dup"] is first


def test_worker_alone_loads_every_table():
    """O processo do worker nao importa a API: so `estudos.worker` precisa montar o mapeamento."""
    code = (
        "import estudos.worker\n"
        "from estudos.core.db import Base\n"
        "assert {'users', 'jobs', 'files'} <= set(Base.metadata.tables)\n"
        "from sqlalchemy.orm import configure_mappers; configure_mappers()\n"
        "Base.metadata.sorted_tables"
    )
    result = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True)
    assert result.returncode == 0, result.stderr


def test_importing_the_worker_registers_the_ai_handlers_module():
    assert worker.ai_handlers is ai_handlers


# --- run_once ----------------------------------------------------------------------------


async def test_run_once_returns_false_on_empty_queue(handlers):
    assert await worker.run_once(SessionLocal, "w1", now=T0) is False


async def test_run_once_runs_handler_and_completes(handlers, user_id):
    seen = {}

    @register("demo")
    async def handle(session, job):
        seen["payload"] = job.payload
        seen["status"] = job.status
        seen["session_in_transaction"] = session.in_transaction()

    job = await _enqueue(user_id, payload={"x": 7})
    assert await worker.run_once(SessionLocal, "w1", now=T0) is True
    assert seen == {"payload": {"x": 7}, "status": "running", "session_in_transaction": True}
    row = await _get(job.id)
    assert (row.status, row.attempts, row.locked_by, row.finished_at) == ("done", 1, None, T0)
    assert await worker.run_once(SessionLocal, "w1", now=T0) is False


async def test_run_once_holds_no_row_lock_during_handler(handlers, user_id):
    job = await _enqueue(user_id)
    probe = {}

    @register("demo")
    async def handle(session, job_):
        async with SessionLocal() as other:
            # NOWAIT falha na hora se a linha estiver travada por outra transacao.
            await other.execute(
                text("SELECT id FROM jobs WHERE id = :id FOR UPDATE NOWAIT"), {"id": job.id}
            )
            probe["ok"] = True

    await worker.run_once(SessionLocal, "w1", now=T0)
    assert probe == {"ok": True}
    assert (await _get(job.id)).status == "done"


async def test_handler_exception_is_recorded_truncated_and_never_crashes_the_loop(
    handlers, user_id
):
    @register("demo")
    async def handle(session, job):
        session.add(Job(kind="efeito", user_id=job.user_id, payload={}))
        await session.flush()
        raise RuntimeError("USER-SECRET-TEXT " + "x" * 2000)

    job = await _enqueue(user_id)
    assert await worker.run_once(SessionLocal, "w1", now=T0) is True
    row = await _get(job.id)
    assert (row.status, row.attempts) == ("queued", 1)
    assert row.run_after == T0 + timedelta(seconds=30)
    assert len(row.last_error) <= 500
    # Excecao comum: so a classe, nunca a mensagem (pode citar texto do usuario).
    assert row.last_error == "RuntimeError"
    # O trabalho do handler que falhou foi desfeito (outra transacao).
    async with SessionLocal() as s:
        assert await s.scalar(select(Job.id).where(Job.kind == "efeito")) is None


async def test_last_error_keeps_message_only_for_fixed_text_errors(handlers, user_id):
    from estudos.modules.ai.providers.base import ProviderRefused, ProviderTimeout

    errors = iter(
        [NonRetryable("mensagem fixa " + "y" * 400), ProviderRefused(), ProviderTimeout()]
    )

    @register("demo")
    async def handle(session, job):
        raise next(errors)

    seen = []
    for _ in range(3):
        job = await _enqueue(user_id)
        await worker.run_once(SessionLocal, "w", now=T0)
        seen.append((await _get(job.id)).last_error)
    assert seen[0] == "NonRetryable: mensagem fixa " + "y" * (200 - len("mensagem fixa "))
    assert seen[1] == f"ProviderRefused: {ProviderRefused.message}"
    assert seen[2] == f"ProviderTimeout: {ProviderTimeout.message}"
    assert all(len(e) <= 500 for e in seen)


async def test_failed_job_retries_with_backoff_then_fails_after_max_attempts(handlers, user_id):
    calls = []

    @register("demo")
    async def handle(session, job):
        calls.append(job.attempts)
        raise RuntimeError("falhou")

    job = await _enqueue(user_id)
    assert await worker.run_once(SessionLocal, "w", now=T0) is True
    assert await worker.run_once(SessionLocal, "w", now=T0 + timedelta(seconds=29)) is False
    assert await worker.run_once(SessionLocal, "w", now=T0 + timedelta(seconds=30)) is True
    row = await _get(job.id)
    assert (row.status, row.run_after) == ("queued", T0 + timedelta(seconds=90))
    assert await worker.run_once(SessionLocal, "w", now=T0 + timedelta(seconds=89)) is False
    assert await worker.run_once(SessionLocal, "w", now=T0 + timedelta(seconds=90)) is True
    row = await _get(job.id)
    assert (row.status, row.attempts, row.finished_at) == (
        "failed",
        3,
        T0 + timedelta(seconds=90),
    )
    assert calls == [1, 2, 3]
    assert await worker.run_once(SessionLocal, "w", now=T0 + timedelta(hours=1)) is False


async def test_non_retryable_marks_failed_without_retry(handlers, user_id):
    @register("demo")
    async def handle(session, job):
        raise NonRetryable("recusado pelo provedor")

    job = await _enqueue(user_id)
    assert await worker.run_once(SessionLocal, "w", now=T0) is True
    row = await _get(job.id)
    assert (row.status, row.attempts, row.finished_at) == ("failed", 1, T0)
    assert row.last_error == "NonRetryable: recusado pelo provedor"


async def test_unknown_kind_marks_failed_without_retry(handlers, user_id):
    job = await _enqueue(user_id, kind="sem-handler")
    assert await worker.run_once(SessionLocal, "w", now=T0) is True
    row = await _get(job.id)
    assert (row.status, row.attempts) == ("failed", 1)
    assert row.last_error == "UnknownKind: sem-handler"


async def test_run_once_does_not_overwrite_a_job_taken_over_meanwhile(handlers, user_id):
    """Se o trabalho foi cancelado (ou retomado por outro) durante o handler, nada e sobrescrito."""
    job = await _enqueue(user_id)

    @register("demo")
    async def handle(session, job_):
        async with SessionLocal() as other:
            row = await other.get(Job, job.id)
            row.status = "cancelled"
            await other.commit()

    await worker.run_once(SessionLocal, "w", now=T0)
    assert (await _get(job.id)).status == "cancelled"


def _heartbeat_tasks():
    return [t for t in asyncio.all_tasks() if t.get_coro().__name__ == "_heartbeat"]


async def test_heartbeat_renews_locked_at_while_handler_runs_and_stops_after(
    handlers, user_id, monkeypatch
):
    monkeypatch.setattr(worker, "HEARTBEAT_SECONDS", 0.01)
    claimed_at = datetime.now(UTC) - timedelta(hours=1)
    job = await _enqueue(user_id, run_after=claimed_at)
    seen = {}

    @register("demo")
    async def slow(session, job_):
        for _ in range(500):  # espera o batimento (no maximo ~5 s), sem depender do relogio
            await asyncio.sleep(0.01)
            if (await _get(job.id)).locked_at > claimed_at:
                seen["renewed"] = True
                seen["running_tasks"] = len(_heartbeat_tasks())
                return

    await worker.run_once(SessionLocal, "w", now=claimed_at)
    assert seen == {"renewed": True, "running_tasks": 1}
    assert _heartbeat_tasks() == []
    assert (await _get(job.id)).status == "done"


async def test_heartbeat_stops_when_the_handler_raises(handlers, user_id, monkeypatch):
    monkeypatch.setattr(worker, "HEARTBEAT_SECONDS", 0.01)

    @register("demo")
    async def boom(session, job):
        await asyncio.sleep(0.05)
        raise RuntimeError("falhou")

    await _enqueue(user_id)
    await worker.run_once(SessionLocal, "w", now=T0)
    assert _heartbeat_tasks() == []


async def test_heartbeat_failure_never_crashes_the_handler(handlers, user_id, monkeypatch, caplog):
    monkeypatch.setattr(worker, "HEARTBEAT_SECONDS", 0.01)

    async def broken(session_factory, job_id, worker_id):
        raise ConnectionError("SENHA-NO-DSN")

    monkeypatch.setattr(worker, "_renew_lock", broken)
    ran = []

    @register("demo")
    async def handle(session, job):
        await asyncio.sleep(0.1)
        ran.append(True)

    job = await _enqueue(user_id)
    with caplog.at_level(logging.DEBUG):
        await worker.run_once(SessionLocal, "w", now=T0)
    assert ran == [True]
    assert (await _get(job.id)).status == "done"
    assert "ConnectionError" in caplog.text
    assert "SENHA-NO-DSN" not in caplog.text


async def test_handler_of_a_job_taken_over_by_another_worker_is_rolled_back(
    handlers, user_id, caplog
):
    """`recover_stale` + `claim` de outro worker durante o handler: os efeitos do primeiro somem."""

    @register("demo")
    async def slow(session, job):
        session.add(Job(kind="efeito-do-primeiro", user_id=job.user_id, payload={}))
        await session.flush()
        async with SessionLocal() as other:  # o outro worker acha o trabalho parado e o pega
            later = T0 + timedelta(minutes=20)
            assert await recover_stale(other, later) == 1
            await other.commit()
        async with SessionLocal() as other:
            taken = await claim(other, ["demo"], "w2", later)
            assert taken.id == job.id and taken.attempts == 2
            await other.commit()

    job = await _enqueue(user_id)
    with caplog.at_level(logging.DEBUG):
        assert await worker.run_once(SessionLocal, "w1", now=T0) is True
    assert "perdido" in caplog.text
    row = await _get(job.id)
    assert (row.status, row.locked_by, row.attempts) == ("running", "w2", 2)
    async with SessionLocal() as s:
        assert await s.scalar(select(Job.id).where(Job.kind == "efeito-do-primeiro")) is None
        row = await s.get(Job, job.id)
        await complete(s, row, now=T0)  # so o segundo worker conclui
        await s.commit()
    assert (await _get(job.id)).status == "done"


async def test_takeover_while_handler_raises_does_not_overwrite_the_new_owner(handlers, user_id):
    @register("demo")
    async def slow(session, job):
        async with SessionLocal() as other:
            later = T0 + timedelta(minutes=20)
            await recover_stale(other, later)
            await claim(other, ["demo"], "w1", later)  # mesmo worker, nova execucao (attempts=2)
            await other.commit()
        raise RuntimeError("falhou")

    job = await _enqueue(user_id)
    await worker.run_once(SessionLocal, "w1", now=T0)
    row = await _get(job.id)
    assert (row.status, row.attempts, row.last_error) == ("running", 2, None)


async def _wait_until_a_session_waits_for_a_lock() -> None:
    query = text("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock'")
    for _ in range(500):
        async with SessionLocal() as probe:
            if await probe.scalar(query):
                return
        await asyncio.sleep(0.01)
    raise AssertionError("nenhuma sessao ficou esperando a trava da linha")


def _complete(session, job):
    return complete(session, job, now=T0)


def _fail_with_retry(session, job):
    return fail(session, job, "falhou", retry=True, now=T0)


@pytest.mark.parametrize("finish", [_complete, _fail_with_retry], ids=["complete", "fail_retry"])
@pytest.mark.parametrize("change", ["cancelled", "taken_over"])
async def test_third_transaction_never_overwrites_a_change_committed_in_the_window(
    user_id, finish, change
):
    """Outra sessao segura a linha: o resultado do worker espera e, se a posse mudou, nao grava."""
    job = await _enqueue(user_id)
    await _claim(["demo"], worker_id="w1")  # attempts = 1
    async with SessionLocal() as other:
        locked = await _lock_job_for_test(other, job.id)
        finisher = asyncio.create_task(
            worker._finish_running(SessionLocal, job.id, "w1", 1, finish)
        )
        await _wait_until_a_session_waits_for_a_lock()
        assert not finisher.done()
        if change == "cancelled":
            locked.status = "cancelled"
        else:
            locked.locked_by, locked.attempts = "w2", 2
        await other.commit()
    await asyncio.wait_for(finisher, timeout=10)
    row = await _get(job.id)
    if change == "cancelled":
        assert (row.status, row.finished_at, row.last_error) == ("cancelled", None, None)
    else:
        assert (row.status, row.locked_by, row.attempts) == ("running", "w2", 2)
        assert (row.finished_at, row.last_error) == (None, None)


async def _lock_job_for_test(session, job_id):
    return await worker._lock_job(session, job_id)


async def test_run_once_logs_only_ids_and_class_names(handlers, user_id, caplog):
    @register("demo")
    async def handle(session, job):
        raise RuntimeError("TEXTO-SECRETO-DO-ALUNO")

    await _enqueue(user_id)
    with caplog.at_level(logging.DEBUG):
        await worker.run_once(SessionLocal, "w", now=T0)
    assert "RuntimeError" in caplog.text
    assert "TEXTO-SECRETO-DO-ALUNO" not in caplog.text


# --- manutencao --------------------------------------------------------------------------


async def test_run_maintenance_runs_every_registered_function(maintenance):
    seen = []

    async def a(session, storage, now):
        seen.append(("a", storage, now))

    async def b(session, storage, now):
        seen.append(("b", storage, now))

    ai_handlers.register_maintenance(a)
    ai_handlers.register_maintenance(b)
    sentinel = object()
    async with SessionLocal() as s:
        await ai_handlers.run_maintenance(s, sentinel, T0)
    assert seen == [("a", sentinel, T0), ("b", sentinel, T0)]


async def test_failing_maintenance_does_not_block_the_next_and_logs_only_class(
    maintenance, user_id, caplog
):
    async def broken(session, storage, now):
        session.add(Job(kind="efeito-quebrado", user_id=user_id, payload={}))
        await session.flush()
        raise ValueError("CONTEUDO-DO-USUARIO")

    async def good(session, storage, now):
        session.add(Job(kind="efeito-bom", user_id=user_id, payload={}))

    ai_handlers.register_maintenance(broken)
    ai_handlers.register_maintenance(good)
    with caplog.at_level(logging.DEBUG):
        async with SessionLocal() as s:
            await ai_handlers.run_maintenance(s, None, T0)
    assert "ValueError" in caplog.text
    assert "CONTEUDO-DO-USUARIO" not in caplog.text
    async with SessionLocal() as s:
        kinds = set((await s.scalars(select(Job.kind))).all())
    assert kinds == {"efeito-bom"}


async def test_run_maintenance_without_functions_is_a_noop(maintenance):
    async with SessionLocal() as s:
        await ai_handlers.run_maintenance(s, None, T0)


# --- laco do worker ----------------------------------------------------------------------


async def test_run_loop_processes_jobs_runs_maintenance_and_stops_on_event(
    handlers, maintenance, user_id, monkeypatch
):
    monkeypatch.setattr(worker, "IDLE_SLEEP", 0.01)
    monkeypatch.setattr(worker, "MAINTENANCE_INTERVAL", 0.0)
    stop = asyncio.Event()
    done = []
    maintained = []

    @register("demo")
    async def handle(session, job):
        done.append(job.payload["n"])
        if len(done) == 2:
            stop.set()

    async def housekeeping(session, storage, now):
        maintained.append(now)

    ai_handlers.register_maintenance(housekeeping)
    first = await _enqueue(user_id, payload={"n": 1}, run_after=datetime.now(UTC))
    await _enqueue(user_id, payload={"n": 2}, run_after=datetime.now(UTC))
    # Um trabalho abandonado por um trabalhador morto volta para a fila na manutencao do laco.
    async with SessionLocal() as s:
        row = await s.get(Job, first.id)
        row.status, row.attempts = "running", 1
        row.locked_at = datetime.now(UTC) - timedelta(hours=1)
        await s.commit()

    await asyncio.wait_for(worker.run_loop(SessionLocal, "w1", stop, storage=None), timeout=15)
    assert sorted(done) == [1, 2]
    assert maintained
    assert (await _get(first.id)).status == "done"


async def test_run_loop_survives_an_error_in_the_iteration(
    handlers, maintenance, monkeypatch, caplog
):
    monkeypatch.setattr(worker, "IDLE_SLEEP", 0.01)
    stop = asyncio.Event()
    calls = []

    async def flaky(session_factory, worker_id, now=None):
        calls.append(1)
        if len(calls) == 1:
            raise ConnectionError("SENHA-NO-DSN")
        stop.set()
        return False

    monkeypatch.setattr(worker, "run_once", flaky)
    with caplog.at_level(logging.DEBUG):
        await asyncio.wait_for(worker.run_loop(SessionLocal, "w1", stop, storage=None), timeout=15)
    assert len(calls) == 2
    assert "ConnectionError" in caplog.text
    assert "SENHA-NO-DSN" not in caplog.text


async def test_run_loop_exits_immediately_when_already_stopped(handlers, maintenance):
    stop = asyncio.Event()
    stop.set()
    await asyncio.wait_for(worker.run_loop(SessionLocal, "w1", stop, storage=None), timeout=15)


def test_backoff_constants_match_the_definition():
    assert jobs_module.BACKOFF_BASE == timedelta(seconds=30)
    assert jobs_module.STALE_AFTER == timedelta(minutes=15)
    assert worker.MAINTENANCE_INTERVAL == 300
    assert worker.IDLE_SLEEP == 2
