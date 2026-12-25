from datetime import datetime
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints

from estudos.core.text import no_control_chars, no_nul


class MeterOut(BaseModel):
    used: int
    limit: int
    resets_at: datetime


class UsageOut(BaseModel):
    provider: str
    is_test: bool  # provedor `echo`: a saida nao vem de uma IA real
    available: bool  # falso sem chave: as rotas que chamam o modelo respondem 503
    daily_chat: MeterOut
    daily_generations: MeterOut
    monthly_tokens: MeterOut
    monthly_recording_minutes: MeterOut


# --- consentimento -------------------------------------------------------------------------


class ConsentIn(BaseModel):
    """`accept` so vale `true`: revogar e `DELETE /ai/consent`."""

    model_config = ConfigDict(extra="forbid")

    accept: Literal[True]
    use_history: bool = False


class ConsentOut(BaseModel):
    accepted: bool  # consentimento ativo (existe e nao foi revogado)
    terms_version: str | None  # versao que o usuario aceitou
    accepted_at: datetime | None
    revoked_at: datetime | None
    use_history: bool  # sempre falso se `can_use_history` for falso
    can_use_history: bool  # adulto com data de nascimento informada
    text_version: str  # versao do texto atual (`CONSENT_VERSION`)
    text: str


# --- preferencias --------------------------------------------------------------------------

LearningStyle = Literal["concise", "deep", "proofs", "examples", "visual", "commented"]
EducationLevel = Literal["fundamental", "medio", "superior"]
NOTES_MAX = 300
STYLES_MAX = 6  # o numero de estilos da lista: sem repeticao, o teto e a propria lista


def _no_duplicates(styles: list[str]) -> list[str]:
    if len(set(styles)) != len(styles):
        raise ValueError("estilo repetido")
    return styles


def _blank_to_none(notes: str) -> str | None:
    return notes or None


# Texto puro: so se tira o espaco das pontas; `<script>` volta como texto, sem interpretar.
Notes = Annotated[
    str,
    StringConstraints(strip_whitespace=True, max_length=NOTES_MAX),
    AfterValidator(no_nul),
    AfterValidator(no_control_chars),
    AfterValidator(_blank_to_none),
]


class PreferencesIn(BaseModel):
    """PUT descreve o conjunto inteiro: campo ausente volta ao padrao."""

    model_config = ConfigDict(extra="forbid")

    styles: Annotated[
        list[LearningStyle], Field(max_length=STYLES_MAX), AfterValidator(_no_duplicates)
    ] = []
    education_level: EducationLevel | None = None
    notes: Notes | None = None


class PreferencesOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    styles: list[LearningStyle] = []
    education_level: EducationLevel | None = None
    notes: str | None = None
