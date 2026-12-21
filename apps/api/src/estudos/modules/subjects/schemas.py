from datetime import date
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class SubjectIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)


class SubjectOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    name: str
    is_catalog: bool
    topic_count: int = 0
    # Assuntos que casaram com a busca (so quando o casamento foi por assunto).
    matched_topics: list[str] = []


class TopicIn(BaseModel):
    name: str = Field(min_length=1, max_length=160)


class TopicOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    subject_id: UUID
    name: str


class EnrollmentIn(BaseModel):
    exam_date: date | None = None
    daily_minutes: int = Field(default=20, ge=5, le=480)


class EnrollmentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    subject_id: UUID
    exam_date: date | None
    daily_minutes: int
