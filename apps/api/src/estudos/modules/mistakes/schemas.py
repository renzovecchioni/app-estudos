from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, Field


class MistakeOut(BaseModel):
    id: UUID
    attempt_id: UUID
    question_id: UUID
    topic_id: UUID
    topic_name: str
    note: str | None
    confirmed_at: datetime | None
    created_at: datetime


class MistakeConfirmIn(BaseModel):
    note: str | None = Field(default=None, max_length=2000)
