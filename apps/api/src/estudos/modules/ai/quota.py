"""Cota de IA por usuario: `reserve` -> chamada ao provedor -> `settle`, `settle_failed` ou
`release`. Guarda so ids, numeros e o nome do modelo, nunca texto do usuario ou do provedor.

`reserve` faz commit (a conexao fica livre durante a chamada). As outras NAO fazem: o acerto entra
na mesma transacao do resultado. Quem devolve a cota e depois levanta erro precisa dar
`await session.commit()` antes, senao o rollback da sessao desfaz a devolucao.

`client_id` (opcional) e a chave de idempotencia do pedido: por usuario, no maximo uma reserva
aberta ou acertada com a mesma chave (`uq_ai_usage_user_client`). `failed` e `released` nao contam,
entao a chamada que falhou pode ser repetida. A reserva devolvida perde a chave: se a chamada dela
ainda terminar e for acertada, nao colide com a que a substituiu.

Reserva sem acerto final deixa de contar depois de `RESERVATION_TTL` (15 min) ou, em `recording`,
de `RECORDING_RESERVATION_TTL` (6 h): a entrada unica da gravacao fica aberta enquanto a aula e
transcrita e resumida. A manutencao do worker (`retention.purge_expired`) fecha as vencidas, com os
mesmos prazos (`oldest_open`).
"""

import json
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_CEILING, Decimal
from math import ceil
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import HTTPException, status
from sqlalchemy import ColumnElement, and_, case, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.config import get_settings
from estudos.modules.ai.models import AiUsage
from estudos.modules.ai.providers.base import (
    LLMRequest,
    ProviderUnavailable,
    ProviderUsage,
    Tier,
    output_budget,
)
from estudos.modules.ai.providers.registry import get_llm_provider
from estudos.modules.ai.schemas import MeterOut, UsageOut
from estudos.modules.users import clock
from estudos.modules.users.models import User

UsageKind = Literal["chat", "generation", "recording", "repair"]

RESERVATION_TTL = timedelta(minutes=15)
RECORDING_RESERVATION_TTL = timedelta(hours=6)
IMAGE_TOKEN_ESTIMATE = 1500
# Teto por contador: entrada + saida ainda cabem em um `integer` do Postgres.
MAX_COUNT = 1_000_000_000


@dataclass
class Reservation:
    usage_id: UUID
    kind: str
    tier: Tier


class QuotaExceeded(HTTPException):
    """429 com `Retry-After`; `detail` diz qual cota acabou e quando ela renova."""

    def __init__(self, which: str, meter: MeterOut, now: datetime) -> None:
        wait = ceil((meter.resets_at - now).total_seconds())
        super().__init__(
            status.HTTP_429_TOO_MANY_REQUESTS,
            {"code": "quota_exceeded", "which": which, **meter.model_dump(mode="json")},
            headers={"Retry-After": str(max(1, wait))},
        )


class RequestInProgress(HTTPException):
    """409: o pedido com este `client_id` ainda esta no provedor."""

    def __init__(self) -> None:
        super().__init__(status.HTTP_409_CONFLICT, {"code": "in_progress"})


class ClientIdReused(HTTPException):
    """409: o `client_id` ja foi acertado. Quem chama procura antes o resultado gravado."""

    def __init__(self) -> None:
        super().__init__(status.HTTP_409_CONFLICT, {"code": "client_id_reused"})


def estimate_tokens(text_chars: int, request: LLMRequest) -> int:
    """Estimativa para `reserve`: texto / 3 + teto de saida + um valor fixo por imagem."""
    images = sum(block.kind == "image" for m in request.messages for block in m.blocks)
    return ceil(text_chars / 3) + output_budget(request) + images * IMAGE_TOKEN_ESTIMATE


def _count(value: object) -> int:
    """Inteiro entre 0 e `MAX_COUNT`; o que nao for `int` de verdade (nem `bool`) vale 0."""
    if not isinstance(value, int) or isinstance(value, bool):
        return 0
    return min(max(value, 0), MAX_COUNT)


def _cost_micros(model: str, input_tokens: int, output_tokens: int) -> int | None:
    """USD x 10^6. O preco e por milhao de tokens, entao tokens x preco ja da micros."""
    raw = get_settings().ai_prices_json
    price = json.loads(raw, parse_float=Decimal).get(model) if raw else None
    if price is None or not (input_tokens or output_tokens):
        return None
    cost = input_tokens * Decimal(price[0]) + output_tokens * Decimal(price[1])
    return int(cost.to_integral_value(ROUND_CEILING))


def _local_midnight(user: User, day: date) -> datetime:
    midnight = datetime(day.year, day.month, day.day, tzinfo=ZoneInfo(user.timezone))
    return midnight.astimezone(UTC)


def oldest_open(now: datetime) -> ColumnElement[datetime]:
    """Reserva criada antes disto está vencida: não conta mais, e a manutenção a fecha."""
    return case(
        (AiUsage.kind == "recording", now - RECORDING_RESERVATION_TTL),
        else_=now - RESERVATION_TTL,
    )


async def _meters(session: AsyncSession, user: User, now: datetime) -> dict[str, MeterOut]:
    """O usado no dia e no mes locais.

    Reserva aberta (dentro do prazo do tipo dela) vale o maior entre o estimado e o ja acertado;
    `settled`, o real; `failed`, so os tokens (o aluno nao perde a mensagem); `released` e reserva
    vencida, nada.
    """
    today = clock.local_today(user, now)
    month = today.replace(day=1)
    next_month = date(month.year + month.month // 12, month.month % 12 + 1, 1)

    is_open = and_(AiUsage.status == "reserved", AiUsage.created_at >= oldest_open(now))
    settled = AiUsage.status == "settled"
    tokens = AiUsage.input_tokens + AiUsage.output_tokens

    def daily(kind: UsageKind) -> ColumnElement[int]:
        return func.count().filter(
            AiUsage.kind == kind, AiUsage.local_day == today, or_(is_open, settled)
        )

    def total(value: ColumnElement[int]) -> ColumnElement[int]:
        return func.coalesce(func.sum(value), 0)

    row = (
        await session.execute(
            select(
                daily("chat"),
                daily("generation"),
                total(
                    case(
                        (is_open, func.greatest(AiUsage.est_tokens, tokens)),
                        (AiUsage.status.in_(("settled", "failed")), tokens),
                        else_=0,
                    )
                ),
                total(
                    case(
                        (AiUsage.kind != "recording", 0),
                        (is_open, func.greatest(AiUsage.est_minutes, AiUsage.minutes)),
                        (settled, AiUsage.minutes),
                        else_=0,
                    )
                ),
            ).where(AiUsage.user_id == user.id, AiUsage.local_month == month)
        )
    ).one()

    settings = get_settings()
    day_reset = _local_midnight(user, today + timedelta(days=1))
    month_reset = _local_midnight(user, next_month)
    return {
        "daily_chat": MeterOut(
            used=row[0], limit=settings.ai_daily_chat_messages, resets_at=day_reset
        ),
        "daily_generations": MeterOut(
            used=row[1], limit=settings.ai_daily_generations, resets_at=day_reset
        ),
        "monthly_tokens": MeterOut(
            used=row[2], limit=settings.ai_monthly_tokens, resets_at=month_reset
        ),
        "monthly_recording_minutes": MeterOut(
            used=row[3], limit=settings.ai_monthly_recording_minutes, resets_at=month_reset
        ),
    }


async def _claim_client_id(
    session: AsyncSession, user_id: UUID, client_id: UUID, now: datetime
) -> None:
    """Libera a chave se a reserva dela venceu; levanta se o pedido ainda roda ou ja terminou."""
    usage = await session.scalar(
        select(AiUsage)
        .where(
            AiUsage.user_id == user_id,
            AiUsage.client_id == client_id,
            AiUsage.status.in_(("reserved", "settled")),
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if usage is None:
        return
    if usage.status == "settled":
        raise ClientIdReused
    ttl = RECORDING_RESERVATION_TTL if usage.kind == "recording" else RESERVATION_TTL
    if usage.created_at >= now - ttl:
        raise RequestInProgress
    usage.status, usage.client_id = "released", None
    await session.flush()


async def reserve(
    session: AsyncSession,
    user: User,
    kind: UsageKind,
    *,
    tier: Tier,
    est_tokens: int = 0,
    minutes: int = 0,
    ref_type: str | None = None,
    ref_id: UUID | None = None,
    client_id: UUID | None = None,
) -> Reservation:
    """Reserva a cota e faz commit; `QuotaExceeded` (429) se nao couber. Com `client_id` repetido,
    `RequestInProgress` ou `ClientIdReused` (409), conferidos antes da cota."""
    est_tokens, minutes = _count(est_tokens), _count(minutes)
    # Uma reserva por vez por usuario: a soma abaixo ja ve a anterior. O commit solta a trava.
    await session.execute(
        select(func.pg_advisory_xact_lock(func.hashtext("ai_quota"), func.hashtext(str(user.id))))
    )
    now = clock.utcnow()
    if client_id is not None:
        await _claim_client_id(session, user.id, client_id, now)
    meters = await _meters(session, user, now)

    # O mes vem antes: com os dois esgotados, o `Retry-After` do dia mandaria voltar cedo demais.
    wanted = {"monthly_tokens": est_tokens}
    if kind == "recording":
        wanted["monthly_recording_minutes"] = minutes
    elif kind == "chat":
        wanted["daily_chat"] = 1
    elif kind == "generation":
        wanted["daily_generations"] = 1
    for which, amount in wanted.items():
        meter = meters[which]
        if meter.used >= meter.limit or meter.used + amount > meter.limit:
            raise QuotaExceeded(which, meter, now)

    today = clock.local_today(user, now)
    usage = AiUsage(
        user_id=user.id,
        kind=kind,
        status="reserved",
        tier=tier,
        est_tokens=est_tokens,
        est_minutes=minutes,
        ref_type=ref_type,
        ref_id=ref_id,
        client_id=client_id,
        local_day=today,
        local_month=today.replace(day=1),
        created_at=now,
    )
    session.add(usage)
    await session.commit()
    return Reservation(usage_id=usage.id, kind=kind, tier=tier)


async def _lock_unsettled(session: AsyncSession, reservation: Reservation) -> AiUsage | None:
    """A entrada, travada, se ainda aceita acerto. `None` se ja foi fechada (repetir nao cobra de
    novo) ou se sumiu com o usuario. `released` ainda aceita: a manutencao solta reservas vencidas,
    e a chamada que terminou depois foi cobrada pelo provedor."""
    return await session.scalar(
        select(AiUsage)
        .where(AiUsage.id == reservation.usage_id, AiUsage.status.in_(("reserved", "released")))
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def _add_actual(usage: AiUsage, model: str, input_tokens: object, output_tokens: object) -> None:
    tokens_in, tokens_out = _count(input_tokens), _count(output_tokens)
    usage.model = model[:60]
    usage.input_tokens = _count(usage.input_tokens + tokens_in)
    usage.output_tokens = _count(usage.output_tokens + tokens_out)
    cost = _cost_micros(model, tokens_in, tokens_out)
    if cost is not None:
        usage.cost_micros = (usage.cost_micros or 0) + cost


async def settle(
    session: AsyncSession,
    reservation: Reservation,
    *,
    model: str,
    input_tokens: int,
    output_tokens: int,
    minutes: int | None = None,
    final: bool = True,
) -> None:
    """Soma o uso real na entrada. `final=False` a mantem aberta para o proximo acerto (gravacao:
    primeiro os minutos, depois os tokens); `final=True` a fecha com os totais."""
    usage = await _lock_unsettled(session, reservation)
    if usage is None:
        return
    _add_actual(usage, model, input_tokens, output_tokens)
    usage.minutes = _count(usage.minutes + _count(minutes))
    if final:
        usage.status = "settled"
        usage.settled_at = clock.utcnow()
    await session.flush()


async def settle_failed(
    session: AsyncSession, reservation: Reservation, *, usage: ProviderUsage | None
) -> None:
    """Chamada sem resposta util. Se o provedor informou o uso, os tokens contam no mes, mas a
    mensagem ou geracao do dia volta para o aluno; sem uso informado, e um `release`."""
    if usage is None:
        await release(session, reservation)
        return
    entry = await _lock_unsettled(session, reservation)
    if entry is None:
        return
    model = usage.model
    if not isinstance(model, str) or not model:
        settings = get_settings()
        cheap = reservation.tier == "cheap"
        model = settings.ai_model_cheap if cheap else settings.ai_model_capable
    _add_actual(entry, model, usage.input_tokens, usage.output_tokens)
    entry.status = "failed"
    entry.settled_at = clock.utcnow()
    await session.flush()


async def release(session: AsyncSession, reservation: Reservation) -> None:
    """Devolve a reserva inteira e solta o `client_id`. Nao mexe em entrada ja fechada."""
    usage = await _lock_unsettled(session, reservation)
    if usage is not None:
        usage.status, usage.client_id = "released", None
        await session.flush()


async def release_repairs(session: AsyncSession, ref_type: str, ref_id: UUID) -> None:
    """Devolve o reparo aberto por uma execução que morreu no meio: ninguém mais vai acertá-lo."""
    await session.execute(
        update(AiUsage)
        .where(
            AiUsage.kind == "repair",
            AiUsage.ref_type == ref_type,
            AiUsage.ref_id == ref_id,
            AiUsage.status == "reserved",
        )
        .values(status="released")
        .execution_options(synchronize_session=False)
    )


async def snapshot(session: AsyncSession, user: User) -> UsageOut:
    settings = get_settings()
    try:
        provider = get_llm_provider(settings)
    except ProviderUnavailable:
        provider = None
    return UsageOut(
        provider=settings.ai_provider,
        is_test=provider is not None and provider.is_test,
        available=provider is not None,
        **await _meters(session, user, clock.utcnow()),
    )
