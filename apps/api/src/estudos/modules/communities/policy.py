"""Regras de acesso e de papel das Comunidades. Funcoes puras, sem I/O.

`status` e o estado do vinculo ("active", "pending", "banned" ou None = sem vinculo) e so
"active" da poderes de membro. Comunidade, canal ou mensagem apagados sao assunto de quem chama
(menos em `can_read_message`, que recebe `deleted`). Valor desconhecido sempre nega.
"""

from typing import Literal

CATEGORIES = (
    "enem",
    "vestibular",
    "concurso",
    "faculdade",
    "escola",
    "idiomas",
    "tecnologia",
    "outro",
)
REACTION_CODES = ("like", "heart", "laugh", "party", "think", "check")
ROLES = ("admin", "moderator", "member")

MAX_OWNED = 10
MAX_MEMBERSHIPS = 50
MAX_CHANNELS = 20
MAX_PENDING_INVITES = 100
MAX_PENDING_REQUESTS = 200  # pedidos de entrada sem resposta por comunidade
MAX_REQUESTS_PER_USER = 50  # pedidos de entrada sem resposta por pessoa
MAX_MESSAGES_PER_DAY = 500
MAX_ATTACHMENTS = 4
BODY_MAX = 2000


def can_see_community(
    *, visibility: str, status: str | None, viewer_participates: bool, restricted_minor: bool
) -> bool:
    """Privada so para membro ativo; publica tambem para quem participa da rede e nao foi banido.

    Menor restrito nunca ve comunidade publica, mesmo que um vinculo antigo tenha ficado no banco.
    """
    if visibility == "private":
        return status == "active"
    if visibility != "public" or restricted_minor or status == "banned":
        return False
    return status == "active" or viewer_participates


def can_join(
    *,
    visibility: str,
    join_policy: str,
    status: str | None,
    viewer_participates: bool,
    restricted_minor: bool,
) -> Literal["active", "pending", "deny"]:
    """Estado do vinculo depois de pedir para entrar por conta propria, ou "deny".

    Privada so entra por convite. Quem ja e membro ativo continua ativo: entrar de novo em
    comunidade com aprovacao nao o rebaixa a pedido pendente.
    """
    if visibility != "public" or restricted_minor or not viewer_participates:
        return "deny"
    if status == "banned":
        return "deny"
    if status == "active" or join_policy == "open":
        return "active"
    return "pending" if join_policy == "approval" else "deny"


def can_read_channel(
    *,
    visibility: str,
    status: str | None,
    role: str | None,
    channel_visibility: str,
    in_channel: bool,
    viewer_participates: bool,
    restricted_minor: bool,
) -> bool:
    """Quem ve a comunidade le os canais publicos (em comunidade publica, inclui a previa).

    Canal privado exige membro ativo que esteja no canal ou seja admin da comunidade.
    """
    if not can_see_community(
        visibility=visibility,
        status=status,
        viewer_participates=viewer_participates,
        restricted_minor=restricted_minor,
    ):
        return False
    if channel_visibility == "public":
        return True
    return (
        channel_visibility == "private" and status == "active" and (in_channel or role == "admin")
    )


def can_write_channel(
    *,
    visibility: str,
    status: str | None,
    role: str | None,
    channel_visibility: str,
    in_channel: bool,
    viewer_participates: bool,
    restricted_minor: bool,
) -> bool:
    """Membro ativo que le o canal; em comunidade publica precisa tambem participar da rede."""
    if status != "active" or not (visibility == "private" or viewer_participates):
        return False
    return can_read_channel(
        visibility=visibility,
        status=status,
        role=role,
        channel_visibility=channel_visibility,
        in_channel=in_channel,
        viewer_participates=viewer_participates,
        restricted_minor=restricted_minor,
    )


def can_read_message(
    *,
    channel_readable: bool,
    is_author: bool,
    hidden: bool,
    deleted: bool,
    blocked: bool,
    community_visibility: str,
    author_is_adult: bool,
) -> bool:
    """Apagada ninguem le; oculta so o autor le; bloqueio vale nos dois sentidos.

    Em comunidade publica, a mensagem de quem nao e adulto com data conhecida so o autor le.
    """
    if not channel_readable or deleted:
        return False
    if is_author:
        return True
    if hidden or blocked:
        return False
    return community_visibility == "private" or author_is_adult


def can_moderate(*, role: str | None) -> bool:
    """Apagar mensagem, gerir canais, convidar e aprovar. Passe o papel de um membro ATIVO."""
    return role in ("admin", "moderator")


def can_administer(*, role: str | None) -> bool:
    """Editar e apagar a comunidade, apagar canais. Passe o papel de um membro ATIVO."""
    return role == "admin"


def can_change_role(
    *, actor_role: str, target_role: str, new_role: str, is_self: bool = False
) -> bool:
    """So admin muda papeis, nunca o proprio. O ultimo admin (409) e checado no banco."""
    return (
        can_administer(role=actor_role)
        and not is_self
        and target_role in ROLES
        and new_role in ROLES
    )


def can_remove_member(*, actor_role: str, target_role: str, is_self: bool = False) -> bool:
    """Remover ou banir: admin alcanca qualquer papel; moderador so member; ninguem a si mesmo.

    Sair da comunidade e outra operacao. O ultimo admin (409) e checado no banco.
    """
    if is_self:
        return False
    if actor_role == "admin":
        return target_role in ROLES
    return actor_role == "moderator" and target_role == "member"


def can_send_image(*, restricted_minor: bool) -> bool:
    return not restricted_minor


def can_invite(
    *, inviter_role: str | None, invitee_restricted_minor: bool, community_visibility: str
) -> bool:
    """Admin ou moderador convida; menor restrito so pode ser convidado para privada."""
    if not can_moderate(role=inviter_role):
        return False
    return community_visibility == "private" or (
        community_visibility == "public" and not invitee_restricted_minor
    )
