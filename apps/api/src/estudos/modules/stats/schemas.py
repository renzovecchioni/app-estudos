from uuid import UUID

from pydantic import BaseModel


class TopicStat(BaseModel):
    topic_id: UUID
    topic_name: str
    subject_id: UUID
    subject_name: str
    attempts: int
    correct: int
    correct_without_hint: int
    accuracy: float


class FirstTryRate(BaseModel):
    total: int
    correct: int
    rate: float | None
