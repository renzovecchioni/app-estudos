from datetime import datetime
from typing import Literal, Self
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

Kind = Literal["note", "link", "pdf", "image"]
Origin = Literal["own", "post", "message"]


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
    kind: Kind
    title: str = Field(min_length=1, max_length=200)
    body: str | None = Field(default=None, max_length=20000)
    url: str | None = Field(default=None, max_length=2000)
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
    created_at: datetime


class FlashcardIn(BaseModel):
    subject_id: UUID
    front: str = Field(min_length=1, max_length=500)
    back: str = Field(min_length=1, max_length=2000)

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
    created_at: datetime
