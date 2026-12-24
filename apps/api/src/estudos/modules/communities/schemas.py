from datetime import datetime
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from estudos.core.text import fold_search, no_control_chars

Category = Literal[
    "enem", "vestibular", "concurso", "faculdade", "escola", "idiomas", "tecnologia", "outro"
]
Visibility = Literal["public", "private"]
PublicJoinPolicy = Literal["open", "approval"]
JoinPolicy = Literal["open", "approval", "invite"]
Role = Literal["admin", "moderator", "member"]
MemberStatus = Literal["active", "pending"]  # banido nunca ve a comunidade


def _single_line(value: str) -> str:
    if "\n" in value or "\t" in value:
        raise ValueError("o nome precisa ter uma linha so")
    return value


# Tamanhos contados depois de tirar os espacos das pontas; sempre texto puro.
Name = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=3, max_length=60),
    AfterValidator(no_control_chars),
    AfterValidator(_single_line),
]
Description = Annotated[
    str,
    StringConstraints(strip_whitespace=True, max_length=500),
    AfterValidator(no_control_chars),
]


NAME_KEY_MAX = 40  # tamanho da coluna `channels.name_key`
MAX_INITIAL_MEMBERS = 500  # os demais entram um a um


def _has_valid_key(value: str) -> str:
    """O nome sem acento nem caixa, que precisa ser unico, tem de existir e caber na coluna."""
    if not 1 <= len(fold_search(value)) <= NAME_KEY_MAX:
        raise ValueError("escolha outro nome")
    return value


ChannelName = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=40),
    AfterValidator(no_control_chars),
    AfterValidator(_single_line),
    AfterValidator(_has_valid_key),
]
Topic = Annotated[
    str,
    StringConstraints(strip_whitespace=True, max_length=200),
    AfterValidator(no_control_chars),
]
InitialMembers = Annotated[list[UUID], Field(max_length=MAX_INITIAL_MEMBERS)]


class CommunityIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Name
    description: Description | None = None
    category: Category
    visibility: Visibility
    # Obrigatoria (`open` ou `approval`) em publica; em privada e sempre `invite`.
    join_policy: JoinPolicy | None = None
    image_file_id: UUID | None = None

    @model_validator(mode="after")
    def _policy_matches(self) -> Self:
        if self.visibility == "private":
            if self.join_policy not in (None, "invite"):
                raise ValueError("comunidade privada so aceita entrada por convite")
            self.join_policy = "invite"
        elif self.join_policy not in ("open", "approval"):
            raise ValueError("escolha se a entrada e livre ou com aprovacao")
        return self


class CommunityUpdate(BaseModel):
    """Campos ausentes nao mudam; `null` limpa a descricao e a imagem. A visibilidade e
    imutavel: envia-la (mesmo igual) e 422."""

    model_config = ConfigDict(extra="forbid")

    name: Name | None = None
    description: Description | None = None
    category: Category | None = None
    join_policy: PublicJoinPolicy | None = None
    image_file_id: UUID | None = None

    @field_validator("name", "category", "join_policy")
    @classmethod
    def _not_null(cls, v):
        if v is None:
            raise ValueError("nao pode ser nulo")
        return v


class CommunityOut(BaseModel):
    """Nunca leva `created_by`, e-mail ou nascimento de ninguem."""

    id: UUID
    name: str
    description: str | None
    category: Category
    visibility: Visibility
    join_policy: JoinPolicy
    # Quem ve a comunidade le a imagem (`files.service._is_visible_community_image`).
    image_file_id: UUID | None
    member_count: int  # so membros ativos
    my_role: Role | None  # so de vinculo ativo
    my_status: MemberStatus | None


class ChannelRef(BaseModel):
    """Nunca leva `created_by`."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    name: str
    topic: str | None
    visibility: Visibility


class ChannelIn(BaseModel):
    """`member_ids` e obrigatoria em privado (pode ser vazia: quem cria sempre entra) e
    proibida em publico, que todos os membros leem."""

    model_config = ConfigDict(extra="forbid")

    name: ChannelName
    topic: Topic | None = None
    visibility: Visibility
    member_ids: InitialMembers | None = None

    @model_validator(mode="after")
    def _members_match(self) -> Self:
        if (self.visibility == "private") != (self.member_ids is not None):
            raise ValueError("canal privado, e so ele, leva a lista de membros")
        return self


class ChannelUpdate(BaseModel):
    """Campos ausentes nao mudam; `null` limpa o topico. `member_ids` so acompanha a troca de
    publico para privado (obrigatoria nela); depois use as rotas de membros."""

    model_config = ConfigDict(extra="forbid")

    name: ChannelName | None = None
    topic: Topic | None = None
    visibility: Visibility | None = None
    member_ids: InitialMembers | None = None

    @field_validator("name", "visibility")
    @classmethod
    def _not_null(cls, v):
        if v is None:
            raise ValueError("nao pode ser nulo")
        return v

    @model_validator(mode="after")
    def _members_match(self) -> Self:
        if self.member_ids is not None and self.visibility != "private":
            raise ValueError("a lista de membros so vale ao tornar o canal privado")
        return self


class ChannelMemberOut(BaseModel):
    id: UUID
    username: str | None
    display_name: str | None


class ChannelMembersOut(BaseModel):
    """Canal publico nao tem lista propria: `public` e verdadeiro e `items`, vazio."""

    items: list[ChannelMemberOut]
    public: bool


class ChannelMembershipOut(BaseModel):
    user_id: UUID
    in_channel: bool


class CommunityDetail(CommunityOut):
    channels: list[ChannelRef]  # so os que o visitante pode ler


class CommunityPage(BaseModel):
    """`mine`: `items` sao as participacoes ativas e `pending` os pedidos de entrada, sem
    paginacao. `discover`: `items` paginados por `next_cursor`."""

    items: list[CommunityOut]
    pending: list[CommunityOut] = []
    next_cursor: str | None = None


class MembershipOut(BaseModel):
    """Estado do vinculo depois de entrar, sair, aprovar, mudar papel, remover ou banir."""

    status: Literal["none", "pending", "active", "banned"]
    role: Role | None  # so de vinculo ativo


class RequestAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    accept: bool


class RoleIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Role


class CommunityPerson(BaseModel):
    """Nunca leva e-mail, nascimento, fuso nem dado de estudo."""

    id: UUID
    username: str | None
    display_name: str | None
    avatar_file_id: UUID | None  # so quando o visitante pode ver a foto


class BanOut(BaseModel):
    """So o que identifica a pessoa para desbanir."""

    id: UUID
    username: str | None
    display_name: str | None


class InvitationIn(BaseModel):
    """O formato do `username` nao e validado aqui: malformado da o mesmo 404 de inexistente."""

    model_config = ConfigDict(extra="forbid")

    username: str


class SentInvitationOut(BaseModel):
    """Para quem convida. O convite pode ter sido feito antes por outro moderador."""

    id: UUID
    community_id: UUID
    username: str  # do convidado
    created_at: datetime


class InvitationOut(BaseModel):
    """Para o convidado, que ainda nao ve a comunidade: so o nome dela e quem convidou."""

    id: UUID
    community_id: UUID
    community_name: str
    inviter_username: str | None  # quem convidou pode ter apagado o proprio `username`
    created_at: datetime


class InvitationAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    accept: bool


class MemberOut(CommunityPerson):
    role: Role
    joined_at: datetime


class MemberPage(BaseModel):
    items: list[MemberOut]
    next_cursor: str | None


class RequestOut(CommunityPerson):
    requested_at: datetime
