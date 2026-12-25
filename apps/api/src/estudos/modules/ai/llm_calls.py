"""Chamada ao modelo dentro de um trabalho do worker: prazo máximo, anotação do que foi cobrado e um
reparo só para o JSON inválido. Usado pela geração de material e pelo resumo de aula.

Nada aqui acerta cota: cada `Charge` leva o uso informado pelo provedor, e quem chamou o acerta na
transação que grava o resultado. Nenhum conteúdo vai para log.
"""

import asyncio
import json
import logging
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from uuid import UUID

from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.modules.ai import quota
from estudos.modules.ai.generation_schemas import InvalidOutput
from estudos.modules.ai.prompts import repair_system, wrap_material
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
from estudos.modules.ai.tiers import tier_for
from estudos.modules.users.models import User

log = logging.getLogger(__name__)


class Stop(Exception):
    """O recurso do trabalho termina em `failed` com `code`, sem nova tentativa."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class Gone(Exception):
    """O aluno cancelou ou apagou o recurso durante o trabalho."""


@dataclass
class Charge:
    """Uma reserva e o que o provedor cobrou por ela (`None`: nada informado)."""

    reservation: quota.Reservation
    usage: ProviderUsage | None = None


def user_message(text: str) -> LLMMessage:
    return LLMMessage(role="user", blocks=[LLMBlock(kind="text", text=text)])


def request_chars(request: LLMRequest) -> int:
    return len(request.system) + sum(len(b.text or "") for m in request.messages for b in m.blocks)


async def call(
    provider: LLMProvider, request: LLMRequest, charge: Charge, *, deadline: float
) -> str:
    """Uma chamada com prazo máximo. Anota em `charge` o que foi cobrado, mesmo na falha."""
    try:
        async with asyncio.timeout(deadline):
            result: LLMResult = await provider.complete(request)
    except (ProviderTimeout, TimeoutError):
        raise Stop("timeout") from None
    except ProviderUnavailable:
        raise Stop("unavailable") from None
    except ProviderError as exc:
        charge.usage = exc.usage
        raise Stop("refused" if isinstance(exc, ProviderRefused) else "provider_error") from None
    except Exception as exc:  # defeito no adaptador: só a classe vai para o log
        log.error("provedor de ia falhou: task=%s erro=%s", request.task, type(exc).__name__)
        raise Stop("provider_error") from None
    charge.usage = ProviderUsage(result.input_tokens, result.output_tokens, result.model)
    if result.stop_reason == "refusal":
        raise Stop("refused")
    if result.stop_reason == "max_tokens":
        # Cortada no meio: o reparo só fecharia as chaves, e o que falta sumiria sem aviso.
        raise Stop("output_too_long")
    if not result.text.strip():
        raise Stop("provider_error")
    return result.text


def _repair_request(
    request: LLMRequest, model: type[BaseModel], raw: str, errors: Sequence[str]
) -> LLMRequest:
    schema = json.dumps(model.model_json_schema(), ensure_ascii=False)
    problem = f"{raw}\n\nErros encontrados:\n" + "\n".join(f"- {error}" for error in errors)
    block = wrap_material("JSON inválido", problem)
    return LLMRequest(
        task="json_repair",
        tier=tier_for("json_repair"),
        system=repair_system(),
        messages=[user_message(f"Esquema esperado:\n{schema}\n\n{block}")],
        max_tokens=request.max_tokens,
    )


async def produce(
    session: AsyncSession,
    provider: LLMProvider,
    request: LLMRequest,
    charges: list[Charge],
    *,
    model: type[BaseModel],
    parse: Callable[[str], dict],
    load_user: Callable[[], Awaitable[User]],
    ref: tuple[str, UUID],
    deadline: float,
) -> dict:
    """A saída validada por `parse`, com no máximo um reparo.

    `charges[0]` é a chamada principal; o reparo faz a própria reserva e a acrescenta à lista.
    `load_user` roda antes de pagar o reparo e levanta `Gone` ou `Stop` se ele não faz mais sentido.
    """
    raw = await call(provider, request, charges[0], deadline=deadline)
    try:
        return parse(raw)
    except InvalidOutput as exc:
        repair = _repair_request(request, model, raw, exc.errors)

    user = await load_user()
    try:
        reservation = await quota.reserve(
            session,
            user,
            "repair",
            tier=repair.tier,
            est_tokens=quota.estimate_tokens(request_chars(repair), repair),
            ref_type=ref[0],
            ref_id=ref[1],
        )
    except quota.QuotaExceeded:
        raise Stop("invalid_output") from None
    charges.append(Charge(reservation))
    try:
        return parse(await call(provider, repair, charges[-1], deadline=deadline))
    except (InvalidOutput, Stop):
        raise Stop("invalid_output") from None
