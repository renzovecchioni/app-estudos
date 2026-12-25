"""Adaptador da Anthropic (SDK oficial), com uma nova tentativa e limite de chamadas simultaneas."""

import asyncio
import base64
import logging
import random
from typing import TYPE_CHECKING

from anthropic import (
    AnthropicError,
    APIConnectionError,
    APIStatusError,
    APITimeoutError,
    AsyncAnthropic,
)
from anthropic.types import Message

from estudos.core.config import Settings
from estudos.modules.ai.providers.base import (
    LLMBlock,
    LLMRequest,
    LLMResult,
    ProviderError,
    ProviderRefused,
    ProviderTimeout,
    ProviderUnavailable,
    ProviderUsage,
    effective_effort,
    output_budget,
)

if TYPE_CHECKING:
    import httpx2

logger = logging.getLogger(__name__)

_ATTEMPTS = 2  # a chamada e UMA nova tentativa
_RETRY_BASE_SECONDS = 0.5
_RETRY_JITTER_SECONDS = 0.5


async def _wait(seconds: float) -> None:
    """Espera entre tentativas; os testes a substituem."""
    await asyncio.sleep(seconds)


class AnthropicProvider:
    name = "anthropic"
    is_test = False

    def __init__(
        self, settings: Settings, *, http_client: "httpx2.AsyncClient | None" = None
    ) -> None:
        key = settings.anthropic_api_key
        if key is None or not key.get_secret_value().strip():
            raise ProviderUnavailable
        # Em DEBUG (ou com ANTHROPIC_LOG=debug) o SDK escreve a requisicao inteira no log, com o
        # texto do usuario. Conteudo nunca vai para log.
        logging.getLogger("anthropic").setLevel(logging.WARNING)
        self._models = {"cheap": settings.ai_model_cheap, "capable": settings.ai_model_capable}
        self._timeout = settings.ai_call_timeout_seconds
        self._slots = asyncio.Semaphore(settings.ai_max_concurrent_calls)
        self._client = AsyncAnthropic(
            api_key=key.get_secret_value().strip(),
            max_retries=0,
            timeout=self._timeout,
            http_client=http_client,
        )

    async def complete(self, request: LLMRequest) -> LLMResult:
        params = self._params(request)
        for attempt in range(1, _ATTEMPTS + 1):
            outcome, retryable = await self._attempt(request.task, params)
            if isinstance(outcome, LLMResult):
                return outcome
            if not retryable or attempt == _ATTEMPTS:
                break
            # Fora do semaforo: quem espera nao ocupa vaga.
            await _wait(_RETRY_BASE_SECONDS + random.random() * _RETRY_JITTER_SECONDS)
        # Lancado fora de qualquer `except`: o erro do fornecedor (que guarda a requisicao, com a
        # chave no cabecalho) nao fica nem em `__cause__` nem em `__context__`.
        raise outcome

    async def _attempt(
        self, task: str, params: dict
    ) -> tuple[LLMResult | ProviderError | ProviderTimeout, bool]:
        """Uma chamada: o resultado, ou o erro generico e se vale tentar de novo."""
        message = usage = None
        reason, retryable = "resposta invalida", False
        try:
            # O prazo do SDK vale por operacao de rede; este limita a chamada inteira.
            async with self._slots, asyncio.timeout(self._timeout):
                message = await self._client.messages.create(**params)
        except (APITimeoutError, TimeoutError):
            reason = "timeout"
        except APIStatusError as exc:
            reason = str(exc.status_code)
            retryable = exc.status_code == 429 or exc.status_code >= 500
        except APIConnectionError:
            reason, retryable = "conexao", True
        except (AnthropicError, ValueError):  # corpo que nao e JSON
            pass
        if isinstance(message, Message):  # um proxy pode devolver 200 com HTML
            usage = _usage(message, params["model"])
            text = _text(message)
            stop_reason = getattr(message, "stop_reason", None)
            answered = stop_reason != "refusal" and bool(text.strip())
            if answered and usage is not None:
                return (
                    LLMResult(
                        text=text,
                        input_tokens=usage.input_tokens,
                        output_tokens=usage.output_tokens,
                        model=usage.model,
                        stop_reason=stop_reason,
                    ),
                    False,
                )
            if not answered and stop_reason is not None:
                reason = stop_reason
        logger.warning(
            "chamada de IA falhou: tarefa=%s modelo=%s motivo=%s", task, params["model"], reason
        )
        if reason == "timeout":
            return ProviderTimeout(), retryable
        error = ProviderRefused if reason == "refusal" else ProviderError
        # Recusa e resposta em branco tambem sao cobradas: o erro leva os tokens para a cota.
        return error(usage=usage), retryable

    def _params(self, request: LLMRequest) -> dict:
        # `request.temperature` nao vai: a API atual recusa parametros de amostragem (400) em todos
        # os modelos, e o SDK 2 nem os aceita.
        return {
            "model": self._models[request.tier],
            "max_tokens": output_budget(request),
            "output_config": {"effort": effective_effort(request)},
            "system": request.system,
            "messages": [
                {"role": m.role, "content": [_block(b) for b in m.blocks]} for m in request.messages
            ],
        }


def _block(block: LLMBlock) -> dict:
    if block.kind == "text":
        return {"type": "text", "text": block.text}
    return {
        "type": "image",
        "source": {
            "type": "base64",
            "media_type": block.mime,
            "data": base64.b64encode(block.data).decode("ascii"),
        },
    }


def _text(message: Message) -> str:
    """Texto visivel; blocos de raciocinio (`thinking`) nao fazem parte da resposta."""
    blocks = getattr(message, "content", None) or []
    return "".join(b.text for b in blocks if b.type == "text")


def _usage(message: Message, configured_model: str) -> ProviderUsage | None:
    """Tokens informados na resposta; `None` se faltarem (o SDK nao valida o corpo)."""
    usage = getattr(message, "usage", None)
    tokens = (getattr(usage, "input_tokens", None), getattr(usage, "output_tokens", None))
    if not all(isinstance(n, int) for n in tokens):
        return None
    return ProviderUsage(*tokens, model=getattr(message, "model", None) or configured_model)
