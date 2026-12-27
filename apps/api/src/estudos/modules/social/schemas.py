from datetime import datetime
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StrictInt,
    StringConstraints,
    field_validator,
    model_validator,
)

from estudos.core.text import PlainText, no_nul

Kind = Literal["text", "doubt", "question", "summary", "material", "achievement", "routine"]
Visibility = Literal["public", "followers"]
AchievementType = Literal["streak", "week_study"]

MAX_ATTACHMENTS = 4
MAX_BODY = 5000


def _not_blank(value: str) -> str:
    if not value.strip():
        raise ValueError("texto vazio")
    return value


NonBlankText = Annotated[PlainText, AfterValidator(_not_blank)]


def _key(text: str) -> str:
    return " ".join(text.split()).casefold()


class QuestionIn(BaseModel):
    """Questao publicada no post. Com alternativas e respondivel; sem elas, so discussao."""

    model_config = ConfigDict(extra="forbid")

    statement: Annotated[NonBlankText, Field(max_length=1000)]
    choices: list[Annotated[NonBlankText, Field(max_length=200)]] | None = Field(
        default=None, min_length=2, max_length=6
    )
    correct_index: int | None = Field(default=None, ge=0)
    explanation: Annotated[PlainText, Field(max_length=1000)] | None = None

    @model_validator(mode="after")
    def _choices_and_answer(self) -> Self:
        if (self.choices is None) != (self.correct_index is None):
            raise ValueError("alternativas e resposta correta vem juntas ou nenhuma")
        if self.choices is not None:
            if len({_key(c) for c in self.choices}) != len(self.choices):
                raise ValueError("as alternativas precisam ser diferentes entre si")
            if self.correct_index >= len(self.choices):
                raise ValueError("a resposta correta esta fora das alternativas")
        return self


class PostIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Kind
    title: Annotated[PlainText, Field(max_length=120)] | None = None
    body: Annotated[PlainText, Field(max_length=MAX_BODY)] | None = None
    visibility: Visibility
    subject_id: UUID | None = None
    topic_id: UUID | None = None
    community_id: UUID | None = None  # publica, com o autor como membro ativo
    attachment_file_ids: list[UUID] = Field(default_factory=list, max_length=MAX_ATTACHMENTS)
    question: QuestionIn | None = None
    achievement_type: AchievementType | None = None
    # Resposta do Tutor (do proprio autor) que originou o post: e a UNICA forma de marcar o post
    # como gerado por IA. A flag `ai_generated` mandada no corpo e descartada em `_drop_flag`.
    ai_message_id: UUID | None = None
    # Chave de idempotencia: repetir a mesma devolve o post ja criado, sem ler o resto do corpo.
    client_id: UUID | None = None

    @model_validator(mode="before")
    @classmethod
    def _drop_flag(cls, data):
        if isinstance(data, dict) and "ai_generated" in data:
            data = {k: v for k, v in data.items() if k != "ai_generated"}
        return data

    @field_validator("attachment_file_ids")
    @classmethod
    def _distinct_files(cls, ids: list[UUID]) -> list[UUID]:
        if len(set(ids)) != len(ids):
            raise ValueError("o mesmo arquivo foi enviado mais de uma vez")
        return ids

    @model_validator(mode="after")
    def _cross_rules(self) -> Self:
        has_text = any(t and t.strip() for t in (self.title, self.body))
        if self.question is not None and self.kind != "question":
            raise ValueError("so um post do tipo questao leva questao")
        if self.kind == "achievement":
            if self.achievement_type is None:
                raise ValueError("escolha o tipo da conquista")
            if self.body is not None:
                raise ValueError("o texto da conquista e montado pelo servidor")
            return self
        if self.achievement_type is not None:
            raise ValueError("so uma conquista leva tipo de conquista")
        if self.kind == "question":
            # O enunciado e o conteudo do post; titulo e corpo sao opcionais.
            if self.question is None:
                raise ValueError("informe a questao")
            return self
        if self.kind == "text":
            # Texto simples: corpo ou anexo (so o titulo nao basta).
            if not (self.body and self.body.strip()) and not self.attachment_file_ids:
                raise ValueError("escreva um texto ou anexe um arquivo")
            return self
        # doubt, summary, material e routine: titulo, corpo ou anexo (uniao das definicoes).
        # `routine` exige imagem (verificado com os arquivos, no service).
        if not (has_text or self.attachment_file_ids):
            raise ValueError("escreva um texto ou anexe um arquivo")
        return self


class AuthorOut(BaseModel):
    id: UUID
    username: str | None
    display_name: str | None
    # So quando a foto e legivel pelo visitante (o autor participa da rede ou e o proprio).
    avatar_file_id: UUID | None


class NamedRef(BaseModel):
    id: UUID
    name: str


class AttachmentOut(BaseModel):
    file_id: UUID
    mime: str


class QuestionView(BaseModel):
    """Questao como o visitante a ve. `correct_index` e `explanation` so para o autor e para
    quem ja respondeu; para os outros vem `null` (o gabarito nunca sai do servidor antes)."""

    statement: str
    choices: list[str] | None
    my_answer_index: int | None
    correct_index: int | None
    explanation: str | None


class AnswerIn(BaseModel):
    """Resposta a uma questao de post: o indice (0 a n-1) da alternativa escolhida."""

    model_config = ConfigDict(extra="forbid")

    choice_index: StrictInt = Field(ge=0)  # estrito: 1.5, "1" e true nao valem


class SaveToSubjectIn(BaseModel):
    """Materia (do catalogo ou do proprio usuario) que recebe a copia do post ou da mensagem."""

    model_config = ConfigDict(extra="forbid")

    subject_id: UUID


class AnswerOut(BaseModel):
    """Unica rota (fora o detalhe do post) em que o gabarito sai para quem acabou de responder."""

    is_correct: bool
    correct_index: int
    explanation: str | None


# Audiencia EFETIVA, calculada na leitura (a mais restrita entre o post e o perfil atual do
# autor): `public` = qualquer pessoa logada; `followers` = seguidores aceitos e o autor;
# `only_author` = so o autor (perfil privado).
EffectiveAudience = Literal["public", "followers", "only_author"]
# `em_analise`: oculto pela moderacao; so o autor chega a ver o post nesse estado.
PostStatus = Literal["visible", "em_analise"]


class PostOut(BaseModel):
    id: UUID
    author: AuthorOut
    kind: Kind
    title: str | None
    body: str | None
    visibility: Visibility  # a escolhida na publicacao
    audience: EffectiveAudience
    subject: NamedRef | None
    topic: NamedRef | None
    # Selo da comunidade. So vem quando ela existe, nao foi apagada e e publica; sem selo a chave
    # nao aparece na resposta (o formato do post da Rede comum nao muda).
    community: NamedRef | None = Field(default=None, exclude_if=lambda v: v is None)
    attachments: list[AttachmentOut]
    question: QuestionView | None
    achievement: dict | None
    support_count: int
    comment_count: int
    answer_count: int
    supported_by_me: bool
    saved_by_me: bool
    status: PostStatus
    ai_generated: bool  # publicado a partir de uma resposta da IA: o app mostra o aviso
    created_at: datetime


class PostPage(BaseModel):
    items: list[PostOut]
    next_cursor: str | None


class FeedPage(BaseModel):
    """Pagina do feed: `following` usa `next_cursor`; `for_you` usa `next_page` (0 a 4)."""

    items: list[PostOut]
    next_cursor: str | None = None
    next_page: int | None = None


# --- comentarios ----------------------------------------------------------------------------

MAX_COMMENT = 2000
CommentMark = Literal["helpful", "accepted"]
# `removido`: apagado (so aparece se tiver respostas visiveis; sem autor nem texto);
# `em_analise`: oculto pela moderacao, visto so pelo proprio autor.
CommentStatus = Literal["visible", "removido", "em_analise"]


class CommentIn(BaseModel):
    """Corpo de 1 a 2000 caracteres DEPOIS de tirar os espacos das pontas; texto puro."""

    model_config = ConfigDict(extra="forbid")

    body: Annotated[
        str,
        StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_COMMENT),
        AfterValidator(no_nul),
    ]
    parent_id: UUID | None = None


class MarkIn(BaseModel):
    """`null` limpa a marca."""

    model_config = ConfigDict(extra="forbid")

    mark: CommentMark | None


class CommentOut(BaseModel):
    id: UUID
    post_id: UUID
    parent_id: UUID | None
    author: AuthorOut | None  # None quando o comentario foi removido
    body: str | None  # None quando o comentario foi removido
    mark: CommentMark | None
    status: CommentStatus
    created_at: datetime


class CommentThread(CommentOut):
    """Comentario de topo com as respostas (um nivel so), da mais antiga a mais nova."""

    replies: list[CommentOut]


class CommentPage(BaseModel):
    items: list[CommentThread]
    next_cursor: str | None


class UserHit(BaseModel):
    username: str
    display_name: str | None
    avatar_file_id: UUID | None


class SubjectHit(BaseModel):
    id: UUID
    name: str


class TopicHit(BaseModel):
    id: UUID
    name: str
    subject_id: UUID
    subject_name: str


class QuestionHit(BaseModel):
    id: UUID
    topic_id: UUID
    statement_excerpt: str  # uma linha, ate 160 caracteres; nunca alternativas nem gabarito
    subject_name: str


class CommunityHit(BaseModel):
    id: UUID
    name: str
    category: str
    member_count: int  # so membros ativos


class SearchOut(BaseModel):
    """Ate 10 itens por tipo; o tipo nao pedido vem como lista vazia.

    `communities` so existe na resposta de `type=communities`: `all` e os outros tipos nao mudam.
    """

    users: list[UserHit]
    posts: list[PostOut]
    subjects: list[SubjectHit]
    topics: list[TopicHit]
    questions: list[QuestionHit]
    communities: list[CommunityHit] | None = Field(default=None, exclude_if=lambda v: v is None)
