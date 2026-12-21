from datetime import UTC, datetime, timedelta
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

MAX_STUDIED_SECONDS = 12 * 3600
_SLACK = timedelta(seconds=5)  # tolerancia entre o relogio do app e a duracao informada
_FUTURE_SLACK = timedelta(seconds=60)
_MAX_AGE = timedelta(days=7)


class StudySessionIn(BaseModel):
    client_id: UUID
    subject_id: UUID
    started_at: AwareDatetime
    ended_at: AwareDatetime
    studied_seconds: int = Field(ge=1, le=MAX_STUDIED_SECONDS)

    @model_validator(mode="after")
    def _coherent(self) -> "StudySessionIn":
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
