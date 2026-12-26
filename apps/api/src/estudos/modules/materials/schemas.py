from datetime import datetime
from typing import Literal, Self
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from estudos.core.text import PlainText

# O que o cliente pode criar (`MaterialIn`): nunca mapa mental, exercicios nem origem de IA.
InputKind = Literal["note", "link", "pdf", "image"]
# So nas SAIDAS e no filtro de listagem: os tipos e origens gerados pelo servidor (Fase 6).
Kind = Literal["note", "link", "pdf", "image", "mindmap", "exercises"]
Origin = Literal["own", "post", "message", "ai", "recording"]


def _clean_url(url: str) -> str:
    """So `http`/`https` com host: `javascript:`, `data:`, `file:` e afins nunca viram link."""
    url = url.strip()
    if any(ch.isspace() or ord(ch) < 32 for ch in url):
        raise ValueError("endereco invalido")
    try:
        parts = urlsplit(url)
        host = parts.hostname
    except ValueError:
        raise ValueError("endereco invalido") from None
    if parts.scheme not in ("http", "https") or not host:
        raise ValueError("use um endereco http:// ou https:// completo")
    return url


class MaterialIn(BaseModel):
    """Material criado pelo proprio usuario: sempre `origin="own"`. Campos de origem (`origin`,
    `source_*`) mandados pelo cliente sao ignorados; so `save-to-subject` os grava."""

    subject_id: UUID
    kind: InputKind
    title: PlainText = Field(min_length=1, max_length=200)
    body: PlainText | None = Field(default=None, max_length=20000)
    url: PlainText | None = Field(default=None, max_length=2000)
    file_id: UUID | None = None

    @field_validator("title")
    @classmethod
    def _title_not_blank(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("nao pode ficar em branco")
        return v

    @model_validator(mode="after")
    def _fields_match_kind(self) -> Self:
        if self.body is not None:
            self.body = self.body.strip() or None
        if self.kind == "note":
            if self.body is None:
                raise ValueError("escreva o texto da nota")
            if self.url is not None or self.file_id is not None:
                raise ValueError("nota nao tem endereco nem arquivo")
        elif self.kind == "link":
            if self.url is None:
                raise ValueError("informe o endereco")
            self.url = _clean_url(self.url)
            if self.body is not None or self.file_id is not None:
                raise ValueError("link nao tem texto nem arquivo")
        else:  # pdf | image
            if self.file_id is None:
                raise ValueError("envie o arquivo")
            if self.url is not None:
                raise ValueError("arquivo nao tem endereco")
        return self


class MaterialOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    subject_id: UUID
    kind: Kind
    title: str
    body: str | None
    url: str | None
    file_id: UUID | None
    origin: Origin
    source_label: str | None
    ai_generated: bool  # so saida: o cliente nunca a envia (o app mostra "Gerado por IA")
    created_at: datetime


class FlashcardIn(BaseModel):
    subject_id: UUID
    front: PlainText = Field(min_length=1, max_length=500)
    back: PlainText = Field(min_length=1, max_length=2000)

    @field_validator("front", "back")
    @classmethod
    def _not_blank(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("nao pode ficar em branco")
        return v


class FlashcardOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    subject_id: UUID
    front: str
    back: str
    ai_generated: bool  # so saida
    created_at: datetime
