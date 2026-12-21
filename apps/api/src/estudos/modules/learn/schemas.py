from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel


class SubjectCard(BaseModel):
    """Resumo de uma materia matriculada. `accuracy`/`progress` nulos = ainda sem dado."""

    subject_id: UUID
    name: str
    is_catalog: bool
    exam_date: date | None
    daily_minutes: int
    topic_count: int
    studied_seconds: int
    answered: int
    correct: int
    accuracy: float | None
    progress: float | None


class FirstTry(BaseModel):
    total: int
    correct: int
    rate: float | None


class TopicOverview(BaseModel):
    topic_id: UUID
    name: str
    answered: int
    correct: int
    accuracy: float | None
    progress: float | None


class SeriesPoint(BaseModel):
    date: str  # YYYY-MM-DD (dia local) ou YYYY-MM-01 (mes local)
    seconds: int


class Series(BaseModel):
    granularity: Literal["day", "month"]
    points: list[SeriesPoint]


Period = Literal["week", "month", "all"]


class SubjectOverview(BaseModel):
    period: Period
    studied_seconds_total: int
    studied_seconds_last_7d: int
    answered: int
    correct: int
    incorrect: int
    accuracy: float | None
    first_try: FirstTry
    topics: list[TopicOverview]
    series: Series


Scope = Literal["all", "new", "wrong", "saved"]


class ScopedQuestion(BaseModel):
    """Enunciado para praticar: sem gabarito nem solucao."""

    id: UUID
    topic_id: UUID
    topic_name: str
    statement: str
    choices: list[str]
    source: str
    license: str | None
    saved: bool


class AttemptItem(BaseModel):
    id: UUID
    question_id: UUID
    topic_name: str
    statement: str
    answer: str
    is_correct: bool
    created_at: datetime
