"""Contrato dos provedores de IA: protocolos, dados e erros. Nenhum fornecedor aparece aqui."""

from dataclasses import dataclass
from typing import ClassVar, Literal, Protocol

Tier = Literal["cheap", "capable"]
Effort = Literal["low", "medium", "high"]

_DEFAULT_EFFORT: dict[Tier, Effort] = {"cheap": "low", "capable": "medium"}
# Tokens reservados para o modelo raciocinar antes de escrever, somados ao tamanho visivel.
THINKING_HEADROOM: dict[Effort, int] = {"low": 1024, "medium": 4096, "high": 8192}


@dataclass
class LLMBlock:
    """`text` usa `text`; `image` usa `mime` e `data` (bytes crus)."""

    kind: Literal["text", "image"]
    text: str | None = None
    mime: str | None = None
    data: bytes | None = None


@dataclass
class LLMMessage:
    role: Literal["user", "assistant"]
    blocks: list[LLMBlock]


@dataclass
class LLMRequest:
    """`max_tokens` e o tamanho VISIVEL da resposta; o teto cobrado e `output_budget`."""

    task: str
    tier: Tier
    system: str
    messages: list[LLMMessage]
    max_tokens: int
    temperature: float | None = None  # sugestao: o adaptador da Anthropic a ignora (API recusa)
    effort: Effort | None = None  # `None`: o padrao da camada (`effective_effort`)


def effective_effort(request: LLMRequest) -> Effort:
    return request.effort or _DEFAULT_EFFORT[request.tier]


def output_budget(request: LLMRequest) -> int:
    """Teto de tokens de saida: o raciocinio tambem conta nele. A cota estima com este valor."""
    return request.max_tokens + THINKING_HEADROOM[effective_effort(request)]


@dataclass
class LLMResult:
    """`text` nunca vem vazio, mas pode vir cortado: confira `stop_reason` (`max_tokens`)."""

    text: str
    input_tokens: int
    output_tokens: int
    model: str
    stop_reason: str


@dataclass(frozen=True)
class ProviderUsage:
    """Tokens que o provedor cobrou por uma chamada sem resposta aproveitavel."""

    input_tokens: int
    output_tokens: int
    model: str


@dataclass
class TranscriptSegment:
    start_ms: int
    end_ms: int
    text: str
    avg_logprob: float | None
    no_speech_prob: float | None


@dataclass
class TranscriptResult:
    segments: list[TranscriptSegment]
    duration_ms: int
    language: str


class LLMProvider(Protocol):
    name: str
    is_test: bool

    async def complete(self, request: LLMRequest) -> LLMResult: ...


class Transcriber(Protocol):
    name: str
    is_test: bool

    async def probe_duration_ms(self, audio: bytes) -> int | None:
        """Duracao segundo o container, sem decodificar o audio; `None` se desconhecida."""
        ...

    async def transcribe(
        self, audio: bytes, *, language: str, limit_ms: int | None = None
    ) -> TranscriptResult:
        """`AudioTooLong` assim que o audio passar de `limit_ms`."""
        ...


class AudioTooLong(Exception):
    """O audio real passa do limite pedido; a transcricao parou."""


class _ProviderFailure(Exception):
    """Mensagem fixa: nao aceita texto, para nada do fornecedor chegar ao log ou ao cliente."""

    message: ClassVar[str]

    def __init__(self) -> None:
        super().__init__(self.message)


class ProviderUnavailable(_ProviderFailure):
    """Sem chave ou sem o pacote de transcricao (503)."""

    message = "A inteligencia artificial nao esta disponivel neste servidor"


class ProviderTimeout(_ProviderFailure):
    """O provedor passou do prazo (504)."""

    message = "A inteligencia artificial demorou demais para responder. Tente novamente"


class ProviderError(_ProviderFailure):
    """O provedor recusou ou falhou (502).

    `usage` vem preenchido quando o provedor respondeu (e cobrou) sem conteudo aproveitavel: a cota
    acerta esses tokens em vez de devolver a reserva.
    """

    message = "A inteligencia artificial falhou ao responder. Tente novamente mais tarde"

    def __init__(self, *, usage: ProviderUsage | None = None) -> None:
        super().__init__()
        self.usage = usage


class ProviderRefused(ProviderError):
    """O modelo se recusou a responder (502, como `ProviderError`)."""

    message = "A inteligencia artificial nao pode responder a este pedido. Tente reformular"
