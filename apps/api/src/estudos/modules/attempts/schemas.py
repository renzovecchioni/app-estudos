from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, Field


class AttemptIn(BaseModel):
    question_id: UUID
    answer: str = Field(min_length=1, max_length=500)
    hint_used: bool = False
    seconds: int | None = Field(default=None, ge=0, le=86_400)


class AttemptOut(BaseModel):
    id: UUID
    is_correct: bool
    correct_answer: str
    short_solution: str
    mistake_id: UUID | None
    review_stage: int
    next_review_at: datetime
