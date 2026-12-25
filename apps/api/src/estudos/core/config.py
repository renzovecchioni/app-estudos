from functools import lru_cache
from typing import Literal

from pydantic import SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql+asyncpg://estudos@127.0.0.1:5434/estudos"
    jwt_secret: str  # obrigatorio: sem default para nunca subir com segredo fraco
    jwt_algorithm: str = "HS256"
    access_token_minutes: int = 15
    refresh_token_days: int = 30
    cors_origins: list[str] = []
    rate_limit_enabled: bool = True
    storage_local_dir: str = ".storage"  # raiz do LocalDiskStorage (dev); fora do git

    # IA (Fase 6). Sem chave, o provedor `anthropic` responde 503; `echo` e so para dev e teste.
    ai_provider: Literal["anthropic", "echo"] = "anthropic"
    transcriber: Literal["faster-whisper", "echo"] = "faster-whisper"
    anthropic_api_key: SecretStr | None = None
    ai_model_cheap: str = "claude-haiku-5-5"
    ai_model_capable: str = "claude-sonnet-5-6"
    # `{"<modelo>": [entrada, saida]}` em USD por milhao de tokens; sem ele o custo fica nulo.
    ai_prices_json: str | None = None
    # Cotas provisorias (decisao de produto em aberto), contadas no fuso do usuario.
    ai_daily_chat_messages: int = 40
    ai_daily_generations: int = 10
    ai_monthly_tokens: int = 1_500_000
    ai_monthly_recording_minutes: int = 600
    ai_max_queued_jobs_per_user: int = 3
    ai_call_timeout_seconds: int = 60
    ai_max_concurrent_calls: int = 8
    whisper_model: str = "small"
    whisper_device: str = "cpu"
    whisper_compute_type: str = "int8"
    whisper_model_dir: str | None = None
    # Trecho com `avg_logprob` abaixo disto, ou `no_speech_prob` acima, e marcado como duvidoso.
    ai_low_logprob: float = -1.0
    ai_high_no_speech: float = 0.6

    @field_validator("jwt_secret")
    @classmethod
    def _strong_secret(cls, v: str) -> str:
        if len(v) < 32:
            raise ValueError("JWT_SECRET precisa ter pelo menos 32 caracteres")
        return v


@lru_cache
def get_settings() -> Settings:
    return Settings()
