from datetime import date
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
