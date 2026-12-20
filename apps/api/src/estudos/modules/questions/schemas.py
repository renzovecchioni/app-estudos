from uuid import UUID

from pydantic import BaseModel, ConfigDict


class QuestionOut(BaseModel):
    """Enunciado sem gabarito nem solucao (so revelados apos tentar)."""

    model_config = ConfigDict(from_attributes=True)
    id: UUID
    topic_id: UUID
    statement: str
    choices: list[str]
    source: str
    license: str | None


class SolutionOut(BaseModel):
    question_id: UUID
    correct_answer: str
    short_solution: str
    step_solution: str | None
