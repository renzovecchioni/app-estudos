"""Escolhe o provedor pela configuracao e guarda uma instancia por processo."""

from importlib.util import find_spec

from estudos.core.config import Settings
from estudos.modules.ai.providers.anthropic import AnthropicProvider
from estudos.modules.ai.providers.base import LLMProvider, ProviderUnavailable, Transcriber
from estudos.modules.ai.providers.echo import EchoProvider, EchoTranscriber
from estudos.modules.ai.providers.whisper import FasterWhisperTranscriber, reset_models

# O limite de chamadas simultaneas vive na instancia: criar outra por requisicao o anularia.
_llm_cache: dict[tuple, LLMProvider] = {}


def get_llm_provider(settings: Settings) -> LLMProvider:
    """`ProviderUnavailable` sem chave; `echo` so com `AI_PROVIDER=echo`."""
    if settings.ai_provider == "echo":
        return EchoProvider()
    # A chave entra como `SecretStr`, que se compara pelo valor e nao aparece em `repr`.
    cache_key = (
        settings.anthropic_api_key,
        settings.ai_model_cheap,
        settings.ai_model_capable,
        settings.ai_call_timeout_seconds,
        settings.ai_max_concurrent_calls,
    )
    if cache_key not in _llm_cache:
        _llm_cache[cache_key] = AnthropicProvider(settings)
    return _llm_cache[cache_key]


def get_transcriber_provider(settings: Settings) -> Transcriber:
    """`ProviderUnavailable` sem `faster-whisper`; `echo` so com `AI_PROVIDER=echo`."""
    if settings.ai_provider == "echo":
        return EchoTranscriber()
    # `TRANSCRIBER=echo` com IA real seria uma transcricao de mentira: conta como indisponivel.
    if settings.transcriber == "echo" or find_spec("faster_whisper") is None:
        raise ProviderUnavailable
    return FasterWhisperTranscriber(
        settings.whisper_model,
        settings.whisper_device,
        settings.whisper_compute_type,
        settings.whisper_model_dir,
    )


def reset_providers() -> None:
    """Esquece as instancias guardadas (testes)."""
    _llm_cache.clear()
    reset_models()
