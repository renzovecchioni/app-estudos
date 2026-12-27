from datetime import datetime
from typing import Annotated, Any, Literal, Self
from uuid import UUID

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)

from estudos.core.text import PlainText, no_control_chars, no_nul
from estudos.modules.ai.generation_schemas import MAX_COUNT, Kind
from estudos.modules.ai.prompts import neutralize
from estudos.modules.ai.recording_schemas import LessonOutput, Part
from estudos.modules.materials.schemas import MaterialOut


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


class ConsentHistoryIn(BaseModel):
    """So o historico: aceitar os termos e `PUT /ai/consent`."""

    model_config = ConfigDict(extra="forbid")

    use_history: bool


class ConsentOut(BaseModel):
    accepted: bool  # consentimento ativo (nao revogado e da versao atual do texto)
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


# --- tutor ---------------------------------------------------------------------------------

TutorMode = Literal["free", "explain", "steps", "hint", "similar", "topic", "check"]
MESSAGE_MAX = 4000
# Folga para ids repetidos (valem uma vez); os tetos reais estão em `attachments` e `context`.
_IdList = Annotated[list[UUID], Field(max_length=20)]


class ConversationIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    subject_id: UUID | None = None
    question_id: UUID | None = None


class ConversationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    subject_id: UUID | None
    question_id: UUID | None
    title: str
    message_count: int
    created_at: datetime
    updated_at: datetime


class ConversationPage(BaseModel):
    items: list[ConversationOut]
    next_cursor: str | None


class MessageIn(BaseModel):
    """`hint_level` é obrigatório no modo `hint` e proibido nos outros. Sem texto, só com anexo."""

    model_config = ConfigDict(extra="forbid")

    text: Annotated[PlainText, Field(max_length=MESSAGE_MAX)] = ""
    mode: TutorMode = "free"
    hint_level: Annotated[int, Field(ge=1, le=3)] | None = None
    file_ids: _IdList = []
    material_ids: _IdList = []
    # Chave de idempotência: repetir a mesma devolve a troca já gravada, sem ler o resto do corpo.
    client_id: UUID | None = None

    @model_validator(mode="after")
    def _check(self) -> Self:
        if (self.mode == "hint") != (self.hint_level is not None):
            raise ValueError("hint_level vale somente, e sempre, no modo hint")
        # `neutralize` tira os caracteres invisíveis: texto só com eles também é vazio.
        if not self.file_ids and not neutralize(self.text).strip():
            raise ValueError("escreva uma mensagem ou envie um anexo")
        return self


class MessageFileOut(BaseModel):
    id: UUID
    mime: str


class MessageOut(BaseModel):
    """`content` é sempre texto puro: o app não interpreta HTML nem Markdown."""

    id: UUID
    role: Literal["user", "assistant"]
    content: str
    mode: TutorMode | None
    hint_level: int | None
    ai_generated: bool  # verdadeiro nas mensagens do assistente
    model: str | None
    files: list[MessageFileOut]
    client_id: UUID | None  # o do envio, só na pergunta: o app reconhece a própria mensagem
    created_at: datetime


class ConversationDetail(ConversationOut):
    messages: list[MessageOut]  # da mais antiga à mais nova


class ChatUsageOut(BaseModel):
    model: str
    input_tokens: int
    output_tokens: int


class SentMessageOut(BaseModel):
    """Na repetição de um `client_id` as mensagens e o uso são os gravados; `sources_used` vem vazio
    e `truncated`/`pdf_truncated` falsos, porque o servidor não os guarda."""

    user_message: MessageOut
    assistant_message: MessageOut
    sources_used: list[str]
    usage: ChatUsageOut
    truncated: bool  # a resposta parou no limite de tamanho
    pdf_truncated: bool  # só o começo do PDF anexado foi lido


# --- compartilhar ----------------------------------------------------------------------------


class SaveToSubjectIn(BaseModel):
    """Matéria (do catálogo ou do usuário) que recebe a resposta como nota. O título é opcional:
    sem ele, vale a primeira linha da resposta."""

    model_config = ConfigDict(extra="forbid")

    subject_id: UUID
    title: (
        Annotated[
            str,
            StringConstraints(strip_whitespace=True, min_length=1, max_length=200),
            AfterValidator(no_nul),
        ]
        | None
    ) = None


# --- geração de material ---------------------------------------------------------------------

FREE_TEXT_MAX = 6000
GenerationStatus = Literal["queued", "running", "ready", "failed", "saved", "cancelled"]


class GenerationIn(BaseModel):
    """Precisa de ao menos uma fonte (materiais, texto ou gravação) ou de um assunto. `count` só
    vale em flashcards, exercises e simulado; sem ele, são 10."""

    model_config = ConfigDict(extra="forbid")

    kind: Kind
    subject_id: UUID
    topic_id: UUID | None = None
    material_ids: _IdList = []
    free_text: Annotated[PlainText, Field(max_length=FREE_TEXT_MAX)] | None = None
    recording_id: UUID | None = None
    count: Annotated[int, Field(ge=1)] | None = None

    @model_validator(mode="after")
    def _check(self) -> Self:
        # `neutralize` tira os caracteres invisíveis: texto só com eles também é vazio.
        if self.free_text is not None and not neutralize(self.free_text).strip():
            self.free_text = None
        if not (self.material_ids or self.free_text or self.recording_id or self.topic_id):
            raise ValueError("escolha um material, um texto, uma gravação ou um assunto")
        if self.count is not None and self.count > MAX_COUNT.get(self.kind, 0):
            raise ValueError("quantidade fora do limite para este tipo")
        return self


class GenerationCreatedOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    status: GenerationStatus


class GenerationOut(BaseModel):
    id: UUID
    kind: Kind
    status: GenerationStatus
    subject_id: UUID
    topic_id: UUID | None
    count: int | None
    # Só em `failed`: refused, provider_error, timeout, unavailable, invalid_output,
    # output_too_long, busy, source_missing, source_unreadable, consent_required ou internal_error.
    error_code: str | None
    sources_used: list[str]
    saved_material_ids: list[UUID]
    ai_generated: Literal[True] = True
    created_at: datetime
    finished_at: datetime | None
    expires_at: datetime


class GenerationDetail(GenerationOut):
    result: dict[str, Any] | None  # formato do tipo em `generation_schemas`; textos puros


class GenerationPage(BaseModel):
    items: list[GenerationOut]
    next_cursor: str | None


class GenerationPatch(BaseModel):
    """Substitui o resultado inteiro."""

    model_config = ConfigDict(extra="forbid")

    result: dict[str, Any]


class GenerationSavedOut(BaseModel):
    materials: list[MaterialOut]
    flashcards: int  # quantos cartões foram criados


# --- gravação de aula ------------------------------------------------------------------------

RECORDING_TITLE_MAX = 120
MAX_DURATION_MS = 120 * 60 * 1000
MAX_NOTES = 200
NOTE_MAX = 500
RetentionDays = Literal[7, 30, 90]
RecordingStatus = Literal["created", "queued", "transcribing", "summarizing", "ready", "failed"]
RecordingTitle = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=RECORDING_TITLE_MAX),
    AfterValidator(no_nul),
]


def _literally_true(value: object) -> object:
    if value is not True:  # `Literal[True]` sozinho aceitaria o número 1
        raise ValueError("o consentimento precisa ser true")
    return value


class RecordingIn(BaseModel):
    """O aceite é explícito e próprio de cada gravação: quem grava declara que tem a autorização
    de quem será gravado. `consent_version` é a versão do texto atual (`GET /ai/consent`)."""

    model_config = ConfigDict(extra="forbid")

    subject_id: UUID
    title: RecordingTitle | None = None
    consent_recording: Annotated[Literal[True], BeforeValidator(_literally_true)]
    consent_version: str
    retention_days: RetentionDays = 30


class RecordingPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: RecordingTitle | None = None
    retention_days: RetentionDays | None = None

    @model_validator(mode="after")
    def _check(self) -> Self:
        if self.title is None and self.retention_days is None:
            raise ValueError("informe o título ou a retenção")
        return self


class RecordingNote(BaseModel):
    """Nota escrita durante a aula; `t_ms` é o instante da gravação."""

    model_config = ConfigDict(extra="forbid")

    t_ms: Annotated[int, Field(strict=True, ge=0, le=MAX_DURATION_MS)]
    text: Annotated[PlainText, Field(max_length=NOTE_MAX)]

    @model_validator(mode="after")
    def _check(self) -> Self:
        if not neutralize(self.text).strip():
            raise ValueError("nota vazia")
        return self


class RecordingNotesIn(BaseModel):
    """Substitui todas as notas; vêm na ordem do tempo (instantes iguais são aceitos)."""

    model_config = ConfigDict(extra="forbid")

    notes: Annotated[list[RecordingNote], Field(max_length=MAX_NOTES)]

    @model_validator(mode="after")
    def _check(self) -> Self:
        times = [note.t_ms for note in self.notes]
        if times != sorted(times):
            raise ValueError("notas fora da ordem do tempo")
        return self


class RecordingOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    subject_id: UUID
    title: str
    status: RecordingStatus
    duration_ms: int | None
    retention_days: RetentionDays
    delete_after: datetime | None  # nulo até o envio do áudio
    error_code: str | None
    retryable: bool  # falhou por um motivo que uma nova tentativa pode resolver
    created_at: datetime


class RecordingOutputOut(LessonOutput):
    truncated: bool  # a transcrição passou do limite: o resumo cobre só a parte inicial
    ai_generated: Literal[True] = True


class RecordingDetail(RecordingOut):
    notes: list[RecordingNote]
    output: RecordingOutputOut | None = None  # só em `ready`


class RecordingOutputPatch(BaseModel):
    """Substitui o resumo inteiro. O aluno decide `needs_review`: ele acabou de conferir."""

    model_config = ConfigDict(extra="forbid")

    output: LessonOutput


class RecordingSaveIn(BaseModel):
    """Partes do resumo (e a transcrição) que vão para a matéria."""

    model_config = ConfigDict(extra="forbid")

    subject_id: UUID
    parts: Annotated[list[Part], Field(min_length=1, max_length=20)]


class RecordingPage(BaseModel):
    items: list[RecordingOut]
    next_cursor: str | None


class SegmentOut(BaseModel):
    """Trecho transcrito, em texto puro. `low_confidence` pede conferência no áudio."""

    model_config = ConfigDict(from_attributes=True)

    idx: int
    start_ms: int
    end_ms: int
    text: str
    confidence: float | None
    low_confidence: bool


class TranscriptPage(BaseModel):
    items: list[SegmentOut]
    next_cursor: str | None
