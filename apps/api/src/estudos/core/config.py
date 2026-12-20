from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql+asyncpg://estudos@127.0.0.1:5434/estudos"
    jwt_secret: str  # obrigatorio: sem default para nunca subir com segredo fraco
    jwt_algorithm: str = "HS256"
    access_token_minutes: int = 15
    refresh_token_days: int = 30
    cors_origins: list[str] = []


@lru_cache
def get_settings() -> Settings:
    return Settings()
