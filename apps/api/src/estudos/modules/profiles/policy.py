"""Regras de privacidade da Rede (ADR 0005). Funcoes puras, sem I/O.

Quem participa: adulto com username. Quem publica: quem participa e nao tem perfil privado.
A audiencia de um post e a mais restritiva entre o post e o perfil atual do autor.
"""

from datetime import date
from typing import Literal

from estudos.modules.users.policy import is_restricted_minor

Audience = Literal["public", "followers", "none"]


def can_participate(
    birth_date: date | None, username: str | None, today: date | None = None
) -> bool:
    return not is_restricted_minor(birth_date, today) and bool(username)


def can_publish(
    birth_date: date | None,
    username: str | None,
    profile_visibility: str,
    today: date | None = None,
) -> bool:
    return can_participate(birth_date, username, today) and profile_visibility != "private"


def effective_audience(post_visibility: str, profile_visibility: str) -> Audience:
    """Perfil privado esconde tudo; so post publico em perfil publico e publico."""
    if profile_visibility == "private":
        return "none"
    if post_visibility == "public" and profile_visibility == "public":
        return "public"
    return "followers"


def can_view_post(
    *,
    is_author: bool,
    audience: str,
    follows_accepted: bool,
    viewer_participates: bool,
    blocked: bool,
    hidden: bool,
    deleted: bool,
) -> bool:
    """Apagado nao aparece nem para o autor; oculto so o autor ve; bloqueio vale nos dois lados.

    Audiencia de seguidores exige seguidor aceito QUE AINDA PARTICIPA da rede (`can_participate`):
    menor restrito ou quem esta sem username so le o publico e os proprios posts, mesmo que um
    vinculo antigo tenha ficado no banco.
    """
    if deleted:
        return False
    if is_author:
        return True
    if blocked or hidden:
        return False
    if audience == "public":
        return True
    return audience == "followers" and follows_accepted and viewer_participates


def can_follow(
    *,
    target_visibility: str,
    target_has_username: bool,
    target_is_minor: bool,
    follower_can_participate: bool,
    blocked: bool,
    is_self: bool,
) -> Literal["accepted", "pending"] | None:
    """Devolve o estado inicial do vinculo, ou None quando nao pode seguir."""
    if is_self or blocked or not follower_can_participate:
        return None
    if target_is_minor or not target_has_username or target_visibility == "private":
        return None
    return "accepted" if target_visibility == "public" else "pending"


def can_view_profile(*, is_self: bool, profile_visibility: str, blocked: bool) -> bool:
    if is_self:
        return True
    return not blocked and profile_visibility != "private"
