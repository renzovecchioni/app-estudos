from datetime import UTC, datetime, timedelta
from typing import Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator

MAX_STUDIED_SECONDS = 12 * 3600
MIN_PLANNED_SECONDS = 5 * 60
MAX_PLANNED_SECONDS = 4 * 3600
_SLACK = timedelta(seconds=5)  # tolerancia entre o relogio do app e a duracao informada
_FUTURE_SLACK = timedelta(seconds=60)
_MAX_AGE = timedelta(days=7)


class StudySessionIn(BaseModel):
    client_id: UUID
    subject_id: UUID
    started_at: AwareDatetime
    ended_at: AwareDatetime
    studied_seconds: int = Field(ge=1, le=MAX_STUDIED_SECONDS)
    method: Literal["free", "pomodoro", "custom"] = "free"
    goal: str | None = None
    planned_seconds: int | None = Field(
        default=None, ge=MIN_PLANNED_SECONDS, le=MAX_PLANNED_SECONDS
    )
    interruptions: int = Field(default=0, ge=0, le=1000)

    @field_validator("goal")
    @classmethod
    def _goal(cls, value: str | None) -> str | None:
        value = value.strip() if value else None
        if value and len(value) > 140:
            raise ValueError("a meta da sessao aceita ate 140 caracteres")
        return value or None

    @model_validator(mode="after")
    def _coherent(self) -> "StudySessionIn":
        if self.method == "custom" and self.planned_seconds is None:
            raise ValueError("a duracao e obrigatoria no metodo personalizado")
        if self.method != "custom" and self.planned_seconds is not None:
            raise ValueError("a duracao so vale no metodo personalizado")
        now = datetime.now(UTC)
        if self.ended_at <= self.started_at:
            raise ValueError("o fim precisa ser depois do inicio")
        if timedelta(seconds=self.studied_seconds) > self.ended_at - self.started_at + _SLACK:
            raise ValueError("o tempo estudado nao cabe no intervalo informado")
        if self.ended_at > now + _FUTURE_SLACK:
            raise ValueError("a sessao nao pode terminar no futuro")
        if self.ended_at < now - _MAX_AGE:
            raise ValueError("a sessao e antiga demais para ser registrada")
        return self


class StudySessionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    subject_id: UUID
    started_at: datetime
    ended_at: datetime
    studied_seconds: int
    method: str
    goal: str | None
    planned_seconds: int | None
    interruptions: int
