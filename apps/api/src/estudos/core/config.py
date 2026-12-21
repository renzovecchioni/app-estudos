from functools import lru_cache

from pydantic import field_validator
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

    @field_validator("jwt_secret")
    @classmethod
    def _strong_secret(cls, v: str) -> str:
        if len(v) < 32:
            raise ValueError("JWT_SECRET precisa ter pelo menos 32 caracteres")
        return v


@lru_cache
def get_settings() -> Settings:
    return Settings()
