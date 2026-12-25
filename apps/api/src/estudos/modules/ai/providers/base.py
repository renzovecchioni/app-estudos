"""Contrato dos provedores de IA: protocolos, dados e erros. Nenhum fornecedor aparece aqui."""

from dataclasses import dataclass
from typing import ClassVar, Literal, Protocol

Tier = Literal["cheap", "capable"]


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
    task: str
    tier: Tier
    system: str
    messages: list[LLMMessage]
    max_tokens: int
    temperature: float | None = None  # sugestao: o adaptador da Anthropic a ignora (API recusa)


@dataclass
class LLMResult:
    """`text` pode vir vazio ou cortado: confira `stop_reason` (`max_tokens`, `refusal`)."""

    text: str
    input_tokens: int
    output_tokens: int
    model: str
    stop_reason: str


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

    async def transcribe(self, audio: bytes, *, language: str) -> TranscriptResult: ...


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
    """O provedor recusou ou falhou (502)."""

    message = "A inteligencia artificial falhou ao responder. Tente novamente mais tarde"
