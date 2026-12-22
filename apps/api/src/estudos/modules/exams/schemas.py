from datetime import date
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

MIN_DATE = date(2000, 1, 1)
MAX_EXAMS = 50


def _clean_title(value: str) -> str:
    value = value.strip()
    if not 1 <= len(value) <= 80:
        raise ValueError("o titulo precisa ter de 1 a 80 caracteres")
    return value


class ExamIn(BaseModel):
    subject_id: UUID
    title: str
    exam_date: date

    _title = field_validator("title")(_clean_title)


class ExamPatch(BaseModel):
    """Campo ausente nao muda; `null` e recusado."""

    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None)
    exam_date: date | None = None

    @field_validator("title", "exam_date", mode="before")
    @classmethod
    def _no_explicit_null(cls, value):
        if value is None:
            raise ValueError("este campo nao aceita valor vazio")
        return value

    @field_validator("title")
    @classmethod
    def _title(cls, value: str) -> str:
        return _clean_title(value)


class ExamOut(BaseModel):
    id: UUID
    subject_id: UUID
    subject_name: str
    title: str
    exam_date: date
    days_left: int  # data - hoje local; negativo = ja passou
