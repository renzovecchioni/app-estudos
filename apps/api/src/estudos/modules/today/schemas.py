from datetime import date, datetime
from uuid import UUID

from pydantic import BaseModel


class Minutes(BaseModel):
    review: int
    new: int
    correction: int


class ReviewItem(BaseModel):
    topic_id: UUID
    topic_name: str
    due_at: datetime
    # Questao inedita do mesmo assunto (None se o usuario ja viu todas).
    question_id: UUID | None


class NewItem(BaseModel):
    question_id: UUID
    topic_id: UUID


class CorrectionItem(BaseModel):
    mistake_id: UUID
    topic_id: UUID
    topic_name: str
    question_id: UUID


class TodayOut(BaseModel):
    subject_id: UUID
    exam_date: date | None
    days_to_exam: int | None
    exam_title: str | None
    daily_minutes: int
    minutes: Minutes
    review: list[ReviewItem]
    new: list[NewItem]
    correction: list[CorrectionItem]
