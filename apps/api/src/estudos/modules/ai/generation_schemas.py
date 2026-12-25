"""Formato da saída de cada tipo de geração: o que o modelo pode devolver e o aluno pode editar.

A mesma validação vale para a resposta do modelo e para o `PATCH` do rascunho. Todo texto é puro:
HTML e Markdown ficam como caracteres, sem interpretação. Chave desconhecida é descartada.
"""

import json
import re
from typing import Annotated, Any, Literal, Self

from pydantic import (
    AfterValidator,
    BaseModel,
    Field,
    ValidationError,
    model_validator,
)

Kind = Literal["summary", "flashcards", "mindmap", "exercises", "simulado", "guide", "exam_review"]

# Tetos de quantidade (Definições da Fase 6), do pedido e da saída.
MAX_COUNT: dict[str, int] = {"flashcards": 40, "exercises": 20, "simulado": 30}
MAX_MINDMAP_DEPTH = 4  # contando a raiz
MAX_MINDMAP_NODES = 60
# O documento vira uma nota: mesmo teto da nota escrita à mão (`MaterialIn.body`).
MAX_DOCUMENT_CHARS = 20_000
MAX_REPORTED_ERRORS = 10

# O Postgres recusa NUL e surrogates soltos; os outros controles não têm uso em texto puro.
_INVALID = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f\ud800-\udfff]")


def _clean(value: str) -> str:
    return _INVALID.sub("", value).strip()


def _text(max_length: int):
    """Texto limpo, sem espaço nas pontas, não vazio e com teto (medido depois da limpeza)."""
    return Annotated[str, AfterValidator(_clean), Field(min_length=1, max_length=max_length)]


Title = _text(200)
Label = _text(120)
Paragraph = _text(8000)


class Section(BaseModel):
    heading: Title
    text: Paragraph


class DocumentOutput(BaseModel):
    title: Title
    sections: Annotated[list[Section], Field(min_length=1, max_length=30)]

    def as_note(self) -> str:
        """Corpo da nota da biblioteca (o título vai em `Material.title`)."""
        return "\n\n".join(f"{s.heading}\n{s.text}" for s in self.sections)

    @model_validator(mode="after")
    def _fits_a_note(self) -> Self:
        if len(self.as_note()) > MAX_DOCUMENT_CHARS:
            raise ValueError(f"o texto passa de {MAX_DOCUMENT_CHARS} caracteres")
        return self


class ExamReviewOutput(DocumentOutput):
    checklist: Annotated[list[_text(500)], Field(min_length=1, max_length=40)]

    def as_note(self) -> str:
        return super().as_note() + "\n\nChecklist\n" + "\n".join(f"- {x}" for x in self.checklist)


class Card(BaseModel):
    front: _text(500)  # os tetos de `FlashcardIn`
    back: _text(2000)


class FlashcardsOutput(BaseModel):
    cards: Annotated[list[Card], Field(min_length=1, max_length=MAX_COUNT["flashcards"])]


class MindmapNode(BaseModel):
    label: Label
    children: list["MindmapNode"] = []


class MindmapOutput(BaseModel):
    root: MindmapNode

    @model_validator(mode="after")
    def _bounded(self) -> Self:
        nodes, level, depth = 0, [self.root], 0
        while level:
            nodes, depth = nodes + len(level), depth + 1
            if depth > MAX_MINDMAP_DEPTH or nodes > MAX_MINDMAP_NODES:
                raise ValueError(
                    f"o mapa passa de {MAX_MINDMAP_DEPTH} níveis ou {MAX_MINDMAP_NODES} nós"
                )
            level = [child for node in level for child in node.children]
        return self


class Item(BaseModel):
    statement: _text(3000)
    choices: Annotated[list[_text(500)], Field(min_length=2, max_length=5)]
    answer_index: Annotated[int, Field(strict=True, ge=0)]
    explanation: _text(3000)

    @model_validator(mode="after")
    def _answer_exists(self) -> Self:
        if self.answer_index >= len(self.choices):
            raise ValueError("answer_index fora das alternativas")
        if len(set(self.choices)) != len(self.choices):
            raise ValueError("alternativas repetidas")
        return self


class ExercisesOutput(BaseModel):
    items: Annotated[list[Item], Field(min_length=1, max_length=MAX_COUNT["exercises"])]


class SimuladoOutput(BaseModel):
    items: Annotated[list[Item], Field(min_length=1, max_length=MAX_COUNT["simulado"])]


OUTPUT_MODELS: dict[Kind, type[BaseModel]] = {
    "summary": DocumentOutput,
    "flashcards": FlashcardsOutput,
    "mindmap": MindmapOutput,
    "exercises": ExercisesOutput,
    "simulado": SimuladoOutput,
    "guide": DocumentOutput,
    "exam_review": ExamReviewOutput,
}


class InvalidOutput(Exception):
    """`errors` diz onde e o que está errado, sem repetir o texto recebido."""

    def __init__(self, errors: list[str]) -> None:
        super().__init__("saída inválida")
        self.errors = errors


def validate_output(kind: Kind, data: Any) -> dict:
    """O resultado limpo, pronto para gravar; `InvalidOutput` se não couber no formato."""
    try:
        return OUTPUT_MODELS[kind].model_validate(data).model_dump()
    except ValidationError as exc:
        found = exc.errors(include_url=False, include_input=False, include_context=False)
        raise InvalidOutput(
            [
                f"{'.'.join(map(str, e['loc'])) or 'raiz'}: {e['msg']}"
                for e in found[:MAX_REPORTED_ERRORS]
            ]
        ) from None


def parse_output(kind: Kind, raw: str, count: int | None) -> dict:
    """Lê a resposta do modelo. Aceita cerca de código ou frase em volta do objeto JSON.

    Acima do teto do tipo a saída é inválida; entre o pedido (`count`) e o teto, o excesso é
    descartado: o aluno nunca recebe mais do que pediu e não se paga um reparo por isso.
    """
    start, end = raw.find("{"), raw.rfind("}")
    try:
        data = json.loads(raw[start : end + 1] if 0 <= start < end else raw)
    except (ValueError, RecursionError):
        raise InvalidOutput(["raiz: não é um objeto JSON válido"]) from None
    result = validate_output(kind, data)
    if count is not None:
        for key in ("cards", "items"):
            if key in result:
                result[key] = result[key][:count]
    return result
