from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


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


def _key(text: str) -> str:
    return " ".join(text.split()).casefold()


class QuestionIn(BaseModel):
    """Questao de multipla escolha escrita pelo usuario (so em materia propria)."""

    topic_id: UUID
    statement: str = Field(min_length=1, max_length=4000)
    choices: list[str]
    correct_answer: str
    short_solution: str = Field(min_length=1, max_length=2000)
    step_solution: str | None = Field(default=None, max_length=8000)

    @field_validator("statement", "short_solution", "correct_answer")
    @classmethod
    def _not_blank(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("nao pode ficar em branco")
        return v

    @field_validator("choices")
    @classmethod
    def _valid_choices(cls, v: list[str]) -> list[str]:
        if not 2 <= len(v) <= 8:
            raise ValueError("use de 2 a 8 alternativas")
        cleaned = [c.strip() for c in v]
        if any(not c or len(c) > 500 for c in cleaned):
            raise ValueError("alternativas de 1 a 500 caracteres")
        if len({_key(c) for c in cleaned}) != len(cleaned):
            raise ValueError("alternativas repetidas")
        return cleaned

    @model_validator(mode="after")
    def _answer_is_a_choice(self) -> "QuestionIn":
        match = next((c for c in self.choices if _key(c) == _key(self.correct_answer)), None)
        if match is None:
            raise ValueError("a resposta certa precisa ser uma das alternativas")
        self.correct_answer = match
        return self
