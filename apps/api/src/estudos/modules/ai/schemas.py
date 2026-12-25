from datetime import datetime

from pydantic import BaseModel


class MeterOut(BaseModel):
    used: int
    limit: int
    resets_at: datetime


class UsageOut(BaseModel):
    provider: str
    is_test: bool  # provedor `echo`: a saida nao vem de uma IA real
    available: bool  # falso sem chave: as rotas que chamam o modelo respondem 503
    daily_chat: MeterOut
    daily_generations: MeterOut
    monthly_tokens: MeterOut
    monthly_recording_minutes: MeterOut
