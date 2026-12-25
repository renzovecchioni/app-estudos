"""Formato do resumo de uma aula: o que o modelo pode devolver e o aluno pode editar.

Cada item cita em `refs` os trechos da transcrição que o sustentam, e `needs_review` pede
conferência no áudio. Todo texto é puro. Chave desconhecida é descartada.
"""

from typing import Annotated, Literal

from pydantic import BaseModel, Field

from estudos.modules.ai.generation_schemas import MAX_COUNT, clean_text

Part = Literal[
    "summary",
    "concepts",
    "formulas",
    "examples",
    "important_points",
    "review_questions",
    "flashcards",
    "transcript",
]

# As Definições só fixam o tamanho do texto; os tetos de quantidade são nossos. Com 20 itens de 800
# caracteres, uma seção inteira ainda cabe em uma nota (20 mil).
MAX_ITEM_CHARS = 800
MAX_ITEMS = 20
MAX_FLASHCARDS = MAX_COUNT["flashcards"]

# O que o prompt pede ao modelo: menos que os tetos acima, que são só segurança. A maior resposta
# que obedece a isto tem cerca de 15 mil caracteres com o JSON, uns 5 mil tokens (3 por token), e
# precisa caber com folga em `SUMMARY_MAX_TOKENS`: resposta cortada é falha.
ASKED_SUMMARY_CHARS = 800
ASKED_ITEMS = 6
ASKED_ITEM_CHARS = 250
ASKED_REFS = 5
ASKED_FLASHCARDS = 10
ASKED_FRONT_CHARS = 120
ASKED_BACK_CHARS = 250
SUMMARY_MAX_TOKENS = 7000


class _Evidence(BaseModel):
    refs: list[int]
    needs_review: bool


class OutputItem(_Evidence):
    text: clean_text(MAX_ITEM_CHARS)


class OutputCard(_Evidence):
    front: clean_text(500)  # os tetos de `FlashcardIn`
    back: clean_text(2000)


_Items = Annotated[list[OutputItem], Field(max_length=MAX_ITEMS)]


class LessonOutput(BaseModel):
    summary: OutputItem
    concepts: _Items
    formulas: _Items
    examples: _Items
    important_points: _Items
    review_questions: _Items
    flashcards: Annotated[list[OutputCard], Field(max_length=MAX_FLASHCARDS)]
