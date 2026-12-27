"""Cota de IA por usuario: reserva antes da chamada, acerto ou devolucao depois."""

import asyncio
from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from estudos.core import db
from estudos.core.config import get_settings
from estudos.core.db import SessionLocal
from estudos.core.deps import CurrentUser, SessionDep
from estudos.modules.ai import quota
from estudos.modules.ai.models import AiUsage
from estudos.modules.ai.providers.base import (
    LLMBlock,
    LLMMessage,
    LLMRequest,
    ProviderUsage,
    output_budget,
)
from estudos.modules.users import clock
from estudos.modules.users.models import User
from tests.ai_routes import AI_ROUTES, route_id
from tests.conftest import auth

NOW = datetime(2026, 12, 24, 15, 0, tzinfo=UTC)  # 12h em Sao Paulo
NEXT_DAY = datetime(2026, 12, 25, 3, 0, tzinfo=UTC)  # meia-noite em Sao Paulo
NEXT_MONTH = datetime(2027, 1, 1, 3, 0, tzinfo=UTC)
METERS = ("daily_chat", "daily_generations", "monthly_tokens", "monthly_recording_minutes")


@pytest.fixture(autouse=True)
def at(monkeypatch):
    """Relogio parado em `NOW`; `at(momento)` o move."""

    def move(moment: datetime) -> None:
        monkeypatch.setattr(clock, "utcnow", lambda: moment)

    move(NOW)
    return move


@pytest.fixture
def config(monkeypatch):
    def change(**values) -> None:
        for name, value in values.items():
            monkeypatch.setattr(get_settings(), name, value)

    return change


async def _user(email: str = "ana@example.com", **extra) -> User:
    async with SessionLocal() as s:
        user = User(email=email, password_hash="x", **extra)
        s.add(user)
        await s.commit()
        return user


@pytest.fixture
async def user():
    return await _user()


async def _reserve(user, kind="chat", *, tier="capable", **extra) -> quota.Reservation:
    async with SessionLocal() as s:
        return await quota.reserve(s, user, kind, tier=tier, **extra)


@pytest.mark.parametrize(
    ("kind", "ttl"),
    [("chat", quota.RESERVATION_TTL), ("recording", quota.RECORDING_RESERVATION_TTL)],
)
async def test_client_id_is_held_for_the_ttl_of_its_kind(user, at, kind, ttl):
    key = uuid4()
    await _reserve(user, kind, client_id=key)
    at(NOW + ttl)
    with pytest.raises(quota.RequestInProgress):
        await _reserve(user, kind, client_id=key)
    at(NOW + ttl + timedelta(seconds=1))
    await _reserve(user, kind, client_id=key)
    async with SessionLocal() as s:
        rows = await s.execute(select(AiUsage.status, AiUsage.client_id))
        assert {tuple(row) for row in rows} == {("released", None), ("reserved", key)}


async def _settle(reservation, *, model="modelo", input_tokens=0, output_tokens=0, **extra) -> None:
    async with SessionLocal() as s:
        await quota.settle(
            s,
            reservation,
            model=model,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            **extra,
        )
        await s.commit()


async def _settle_failed(reservation, usage) -> None:
    async with SessionLocal() as s:
        await quota.settle_failed(s, reservation, usage=usage)
        await s.commit()


async def _release(reservation) -> None:
    async with SessionLocal() as s:
        await quota.release(s, reservation)
        await s.commit()


async def _row(reservation) -> AiUsage:
    async with SessionLocal() as s:
        return await s.get(AiUsage, reservation.usage_id)


async def _used(user) -> tuple[int, int, int, int]:
    """(chat do dia, geracoes do dia, tokens do mes, minutos do mes)."""
    async with SessionLocal() as s:
        out = await quota.snapshot(s, user)
    return tuple(getattr(out, name).used for name in METERS)


async def _denied(user, kind="chat", **extra) -> dict:
    with pytest.raises(HTTPException) as caught:
        await _reserve(user, kind, **extra)
    assert caught.value.status_code == 429
    return caught.value.detail


# --- reservar, acertar, devolver ---------------------------------------------------------


async def test_reserve_counts_against_limit_and_settle_replaces_estimate_with_actual(user, config):
    config(ai_daily_chat_messages=2)
    ref = uuid4()
    first = await _reserve(user, est_tokens=900, ref_type="conversation", ref_id=ref)
    assert (first.kind, first.tier) == ("chat", "capable")
    assert await _used(user) == (1, 0, 900, 0)

    row = await _row(first)
    assert (row.status, row.est_tokens, row.model, row.settled_at) == ("reserved", 900, None, None)
    assert (row.ref_type, row.ref_id) == ("conversation", ref)
    assert (row.local_day, row.local_month) == (date(2026, 12, 24), date(2026, 12, 1))

    await _settle(first, model="claude-x", input_tokens=100, output_tokens=50)
    assert await _used(user) == (1, 0, 150, 0)
    row = await _row(first)
    assert (row.status, row.model, row.settled_at) == ("settled", "claude-x", NOW)
    assert (row.input_tokens, row.output_tokens) == (100, 50)

    await _reserve(user)
    assert (await _denied(user))["used"] == 2


async def test_reserve_inserts_exactly_one_row_and_a_denied_one_inserts_none(user, config):
    config(ai_daily_chat_messages=1)
    await _reserve(user)
    await _denied(user)
    async with SessionLocal() as s:
        assert await s.scalar(select(func.count()).select_from(AiUsage)) == 1


async def test_release_gives_the_quota_back(user, config):
    config(ai_daily_chat_messages=1)
    reservation = await _reserve(user, est_tokens=500)
    await _release(reservation)
    assert await _used(user) == (0, 0, 0, 0)
    assert (await _row(reservation)).status == "released"
    await _reserve(user)


async def test_stale_reservation_older_than_15_minutes_counts_zero(user, config, at):
    config(ai_daily_chat_messages=1)
    await _reserve(user, est_tokens=500)
    at(NOW + timedelta(minutes=15))
    assert await _used(user) == (1, 0, 500, 0)
    await _denied(user)
    at(NOW + timedelta(minutes=15, seconds=1))
    assert await _used(user) == (0, 0, 0, 0)
    await _reserve(user)


async def test_open_recording_counts_for_6_hours_and_then_zero(user, config, at):
    """Transcrever e resumir uma aula longa passa de 15 min; a entrada unica segue contando."""
    config(ai_monthly_recording_minutes=60)
    reservation = await _reserve(user, "recording", est_tokens=500, minutes=40)
    await _settle(reservation, minutes=45, final=False)
    for age in (timedelta(minutes=16), timedelta(hours=6)):
        at(NOW + age)
        assert await _used(user) == (0, 0, 500, 45)
        assert (await _denied(user, "recording", minutes=16))["used"] == 45
    at(NOW + timedelta(hours=6, seconds=1))
    assert await _used(user) == (0, 0, 0, 0)
    await _reserve(user, "recording", minutes=16)


@pytest.mark.parametrize("kind", ["chat", "generation", "repair"])
async def test_other_kinds_still_expire_after_15_minutes(user, at, kind):
    await _reserve(user, kind, est_tokens=500)
    at(NOW + timedelta(minutes=15))
    assert (await _used(user))[2] == 500
    at(NOW + timedelta(minutes=15, seconds=1))
    assert await _used(user) == (0, 0, 0, 0)


async def test_late_settle_of_a_stale_or_released_reservation_still_records_real_use(user, at):
    stale, swept = await _reserve(user), await _reserve(user)
    await _release(swept)  # o que a manutencao do worker faz com a vencida
    at(NOW + timedelta(hours=1))
    await _settle(stale, input_tokens=10)
    await _settle(swept, input_tokens=5)
    assert await _used(user) == (2, 0, 15, 0)


async def test_a_closed_entry_is_not_charged_twice_nor_released(user):
    reservation = await _reserve(user)
    await _settle(reservation, input_tokens=10, output_tokens=5)
    await _settle(reservation, input_tokens=10, output_tokens=5)
    await _settle_failed(reservation, ProviderUsage(7, 7, "m"))
    await _release(reservation)
    assert await _used(user) == (1, 0, 15, 0)


async def test_settle_is_atomic_with_the_callers_transaction(user):
    reservation = await _reserve(user, est_tokens=40)
    async with SessionLocal() as s:
        await quota.settle(s, reservation, model="m", input_tokens=1, output_tokens=1)
        await s.rollback()
    assert (await _row(reservation)).status == "reserved"


# --- gravacao: uma entrada, varios acertos -----------------------------------------------


async def test_settle_not_final_accumulates_on_the_same_open_entry(user):
    reservation = await _reserve(user, "recording", est_tokens=1000, minutes=30)
    assert await _used(user) == (0, 0, 1000, 30)

    await _settle(reservation, model="whisper", minutes=12, final=False)
    row = await _row(reservation)
    assert (row.status, row.minutes, row.settled_at) == ("reserved", 12, None)
    assert await _used(user) == (0, 0, 1000, 30)  # aberta: vale o maior, estimado ou real

    await _settle(reservation, input_tokens=900, output_tokens=300, minutes=20, final=False)
    assert await _used(user) == (0, 0, 1200, 32)

    await _settle(reservation, model="claude-x", input_tokens=5, output_tokens=5, final=True)
    row = await _row(reservation)
    assert (row.status, row.model, row.minutes) == ("settled", "claude-x", 32)
    assert (row.input_tokens, row.output_tokens) == (905, 305)
    assert await _used(user) == (0, 0, 1210, 32)


async def test_final_settle_replaces_the_minutes_estimate_with_the_actual(user):
    reservation = await _reserve(user, "recording", est_tokens=1000, minutes=30)
    await _settle(reservation, minutes=12, final=False)
    await _settle(reservation, input_tokens=100, output_tokens=50)
    assert await _used(user) == (0, 0, 150, 12)


# --- falha com e sem uso informado -------------------------------------------------------


async def test_settle_failed_with_usage_charges_tokens_but_not_the_daily_count(user, config):
    config(ai_daily_chat_messages=1, ai_daily_generations=1)
    chat = await _reserve(user, est_tokens=5000)
    await _settle_failed(chat, ProviderUsage(100, 50, "claude-x"))
    generation = await _reserve(user, "generation", est_tokens=5000)
    await _settle_failed(generation, ProviderUsage(10, 5, "claude-x"))
    recording = await _reserve(user, "recording", est_tokens=5000, minutes=9)
    await _settle(recording, minutes=9, final=False)
    await _settle_failed(recording, ProviderUsage(1, 1, "claude-x"))

    assert await _used(user) == (0, 0, 167, 0)
    row = await _row(chat)
    assert (row.status, row.model, row.settled_at) == ("failed", "claude-x", NOW)
    await _reserve(user)


async def test_settle_failed_without_usage_is_a_release(user):
    reservation = await _reserve(user, est_tokens=5000)
    await _settle_failed(reservation, None)
    assert (await _row(reservation)).status == "released"
    assert await _used(user) == (0, 0, 0, 0)


@pytest.mark.parametrize("bad", [-5, True, "12", 1.5, None])
async def test_token_counts_from_the_provider_are_clamped(user, bad):
    failed = await _reserve(user)
    await _settle_failed(failed, ProviderUsage(bad, 7, "m"))
    settled = await _reserve(user)
    await _settle(settled, input_tokens=bad, output_tokens=7)
    for reservation in (failed, settled):
        row = await _row(reservation)
        assert (row.input_tokens, row.output_tokens) == (0, 7)


async def test_absurd_token_counts_do_not_overflow_the_column(user):
    reservation = await _reserve(user)
    await _settle(reservation, input_tokens=10**30, output_tokens=10**30, final=False)
    await _settle(reservation, input_tokens=10**30, output_tokens=10**30)
    assert (await _used(user))[2] == 2 * quota.MAX_COUNT


@pytest.mark.parametrize("bad", [None, 3, ""])
@pytest.mark.parametrize(
    ("tier", "expected"), [("cheap", "modelo-barato"), ("capable", "modelo-capaz")]
)
async def test_settle_failed_uses_the_configured_model_when_the_reported_is_invalid(
    user, config, bad, tier, expected
):
    config(ai_model_cheap="modelo-barato", ai_model_capable="modelo-capaz")
    reservation = await _reserve(user, tier=tier)
    await _settle_failed(reservation, ProviderUsage(1, 1, bad))
    assert (await _row(reservation)).model == expected


# --- limites -----------------------------------------------------------------------------


async def test_parallel_reserves_cannot_exceed_the_limit(user, config):
    config(ai_daily_chat_messages=5)
    results = await asyncio.gather(*(_reserve(user) for _ in range(20)), return_exceptions=True)
    granted = [r for r in results if isinstance(r, quota.Reservation)]
    denied = [r for r in results if isinstance(r, HTTPException) and r.status_code == 429]
    assert (len(granted), len(denied)) == (5, 15)
    assert (await _used(user))[0] == 5


async def test_quota_is_per_user(user, config):
    config(ai_daily_chat_messages=1)
    bia = await _user("bia@example.com")
    await _reserve(user, est_tokens=10)
    await _denied(user)
    assert await _used(bia) == (0, 0, 0, 0)
    await _reserve(bia)


async def test_day_and_month_follow_the_user_timezone(config, at):
    config(ai_daily_chat_messages=1)
    sp = await _user("sp@example.com", timezone="America/Sao_Paulo")

    at(datetime(2026, 12, 31, 2, 59, tzinfo=UTC))  # 30/12, 23h59 em Sao Paulo
    first = await _reserve(sp, est_tokens=100)
    await _settle(first, input_tokens=100)
    assert (await _row(first)).local_day == date(2026, 12, 30)
    await _denied(sp)

    at(datetime(2026, 12, 31, 3, 0, tzinfo=UTC))  # 31/12, 0h em Sao Paulo
    assert await _used(sp) == (0, 0, 100, 0)
    second = await _reserve(sp)
    await _settle(second, input_tokens=1)

    at(datetime(2027, 1, 1, 2, 59, tzinfo=UTC))  # ainda dezembro em Sao Paulo, janeiro em UTC
    assert await _used(sp) == (1, 0, 101, 0)
    at(datetime(2027, 1, 1, 3, 0, tzinfo=UTC))
    assert await _used(sp) == (0, 0, 0, 0)
    third = await _row(await _reserve(sp))
    assert (third.local_day, third.local_month) == (date(2027, 1, 1), date(2027, 1, 1))


@pytest.fixture
def reserve_route(app):
    """Rota de teste que so reserva, para ver a resposta HTTP da cota estourada."""

    @app.post("/test/reserve")
    async def _route(user: CurrentUser, session: SessionDep):
        await quota.reserve(session, user, "chat", tier="capable")
        return {"ok": True}


async def test_429_body_has_code_limit_used_resets_at_and_retry_after_header(
    reserve_route, client, ana, config
):
    config(ai_daily_chat_messages=1)
    assert (await client.post("/test/reserve", headers=auth(ana))).status_code == 200
    r = await client.post("/test/reserve", headers=auth(ana))
    assert r.status_code == 429
    assert r.json()["detail"] == {
        "code": "quota_exceeded",
        "which": "daily_chat",
        "limit": 1,
        "used": 1,
        "resets_at": "2026-12-25T03:00:00Z",
    }
    assert r.headers["retry-after"] == str(12 * 3600)


async def test_daily_generations_have_their_own_limit(user, config):
    config(ai_daily_chat_messages=1, ai_daily_generations=1)
    await _reserve(user, "generation")
    assert (await _denied(user, "generation"))["which"] == "daily_generations"
    await _reserve(user, "chat")


async def test_monthly_tokens_and_recording_minutes_limits(user, config):
    config(ai_monthly_tokens=1000, ai_monthly_recording_minutes=60)
    await _settle(await _reserve(user, est_tokens=1), input_tokens=300, output_tokens=300)
    denied = await _denied(user, "generation", est_tokens=401)
    assert (denied["which"], denied["limit"], denied["used"]) == ("monthly_tokens", 1000, 600)
    assert denied["resets_at"] == "2027-01-01T03:00:00Z"
    await _reserve(user, "generation", est_tokens=400)  # chega exatamente ao teto
    # Teto atingido bloqueia ate pedido sem estimativa.
    assert (await _denied(user, "repair"))["which"] == "monthly_tokens"

    config(ai_monthly_tokens=1_000_000)
    await _reserve(user, "recording", minutes=50)
    denied = await _denied(user, "recording", minutes=11)
    assert (denied["which"], denied["limit"], denied["used"]) == (
        "monthly_recording_minutes",
        60,
        50,
    )
    await _reserve(user, "recording", minutes=10)
    await _reserve(user, "chat")  # minutos esgotados nao bloqueiam o Tutor


async def test_when_day_and_month_are_exhausted_the_429_points_to_the_month(user, config):
    """Senao o `Retry-After` mandaria tentar amanha, e a tentativa falharia de novo."""
    config(ai_daily_chat_messages=1, ai_monthly_tokens=100)
    await _reserve(user, est_tokens=100)
    assert (await _denied(user))["which"] == "monthly_tokens"


async def test_repair_counts_tokens_but_not_the_daily_limits(user, config):
    config(ai_daily_chat_messages=1, ai_daily_generations=1)
    await _reserve(user, "chat")
    await _reserve(user, "generation")
    repair = await _reserve(user, "repair", est_tokens=70)
    assert await _used(user) == (1, 1, 70, 0)
    await _settle(repair, input_tokens=20, output_tokens=10)
    assert await _used(user) == (1, 1, 30, 0)


# --- estimativa e custo ------------------------------------------------------------------


def _request(*blocks: LLMBlock, **extra) -> LLMRequest:
    return LLMRequest(
        task="tutor",
        tier="capable",
        system="",
        messages=[LLMMessage("user", list(blocks))],
        max_tokens=1500,
        **extra,
    )


def test_estimate_tokens_is_a_third_of_the_text_plus_the_output_budget():
    request = _request(LLMBlock("text", text="oi"))
    assert quota.estimate_tokens(0, request) == output_budget(request) == 1500 + 4096
    assert quota.estimate_tokens(300, request) == 100 + output_budget(request)
    assert quota.estimate_tokens(301, request) == 101 + output_budget(request)
    hard = _request(effort="high")
    assert quota.estimate_tokens(300, hard) == 100 + output_budget(hard)


def test_estimate_tokens_adds_a_constant_per_image():
    image = LLMBlock("image", mime="image/png", data=b"x")
    request = _request(LLMBlock("text", text="oi"), image, image)
    expected = 1 + output_budget(request) + 2 * quota.IMAGE_TOKEN_ESTIMATE
    assert quota.estimate_tokens(3, request) == expected


async def test_cost_micros_only_when_prices_configured(user, config):
    config(ai_prices_json=None)
    free = await _reserve(user)
    await _settle(free, model="claude-x", input_tokens=1000, output_tokens=100)
    assert (await _row(free)).cost_micros is None

    config(ai_prices_json='{"claude-x": [3, 15.5]}')
    priced = await _reserve(user, "recording")
    await _settle(priced, model="whisper", minutes=3, final=False)
    assert (await _row(priced)).cost_micros is None
    await _settle(priced, model="claude-x", input_tokens=1000, output_tokens=100, final=False)
    await _settle(priced, model="claude-x", input_tokens=1000, output_tokens=0)
    assert (await _row(priced)).cost_micros == 3000 + 1550 + 3000

    failed = await _reserve(user)
    await _settle_failed(failed, ProviderUsage(10, 0, "claude-x"))
    assert (await _row(failed)).cost_micros == 30

    unknown = await _reserve(user)
    await _settle(unknown, model="outro", input_tokens=1000, output_tokens=100)
    assert (await _row(unknown)).cost_micros is None


# --- GET /ai/usage -----------------------------------------------------------------------


async def test_snapshot_reports_provider_and_is_test_flag(user, config):
    config(ai_provider="echo")
    async with SessionLocal() as s:
        out = await quota.snapshot(s, user)
    assert (out.provider, out.is_test, out.available) == ("echo", True, True)
    config(ai_provider="anthropic")
    async with SessionLocal() as s:
        out = await quota.snapshot(s, user)
    assert (out.provider, out.is_test, out.available) == ("anthropic", False, False)


async def test_usage_route_works_without_consent_and_without_key(client, ana):
    r = await client.get("/ai/usage", headers=auth(ana))
    assert r.status_code == 200, r.text
    day, month = "2026-12-25T03:00:00Z", "2027-01-01T03:00:00Z"
    assert r.json() == {
        "provider": "anthropic",
        "is_test": False,
        "available": False,
        "daily_chat": {"used": 0, "limit": 40, "resets_at": day},
        "daily_generations": {"used": 0, "limit": 10, "resets_at": day},
        "monthly_tokens": {"used": 0, "limit": 1_500_000, "resets_at": month},
        "monthly_recording_minutes": {"used": 0, "limit": 600, "resets_at": month},
    }


async def test_usage_route_is_rate_limited(client, ana):
    statuses = [(await client.get("/ai/usage", headers=auth(ana))).status_code for _ in range(61)]
    assert statuses == [200] * 60 + [429]


@pytest.mark.parametrize("route", AI_ROUTES, ids=route_id)
async def test_every_ai_route_requires_authentication(client, route):
    # Ids de mentira bastam: sem token a rota nem olha o recurso.
    path = "/".join(str(uuid4()) if p.startswith("{") else p for p in route.path.split("/"))
    assert (await client.request(route.method, path, json=route.body)).status_code == 401


def test_every_ai_route_is_listed(app):
    registered = {
        (method.upper(), path)
        for path, methods in app.openapi()["paths"].items()
        if path.startswith(("/ai/", "/recordings"))
        for method in methods
    }
    listed = [(r.method, r.path) for r in AI_ROUTES]
    assert len(listed) == len(set(listed))
    assert registered == set(listed)


# --- conexao livre durante a chamada -----------------------------------------------------


async def test_reserve_commits_so_the_connection_is_free_before_the_provider_call(
    app, client, ana, monkeypatch
):
    """Com UMA conexao no pool, outra requisicao so completa se a reserva a devolveu."""
    calling, answer = asyncio.Event(), asyncio.Event()

    @app.post("/test/call")
    async def _route(user: CurrentUser, session: SessionDep):
        reservation = await quota.reserve(session, user, "chat", tier="capable")
        calling.set()
        await answer.wait()  # a "chamada" ao provedor
        await quota.settle(session, reservation, model="m", input_tokens=1, output_tokens=1)
        return {"usage_id": str(reservation.usage_id)}

    small = create_async_engine(
        get_settings().database_url, pool_size=1, max_overflow=0, pool_timeout=5
    )
    monkeypatch.setattr(db, "SessionLocal", async_sessionmaker(small, expire_on_commit=False))
    try:
        async with asyncio.timeout(30):
            call = asyncio.create_task(client.post("/test/call", headers=auth(ana)))
            try:
                await calling.wait()
                assert small.pool.checkedout() == 0
                r = await client.get("/ai/usage", headers=auth(ana))
                assert r.status_code == 200
                assert r.json()["daily_chat"]["used"] == 1  # a reserva ja esta gravada
                assert not call.done()
            finally:
                answer.set()
            assert (await call).status_code == 200
    finally:
        await small.dispose()
    async with SessionLocal() as s:
        assert (await s.scalars(select(AiUsage.status))).all() == ["settled"]
