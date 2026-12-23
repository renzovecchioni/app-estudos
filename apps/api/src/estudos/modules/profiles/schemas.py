from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict


class BlockedUser(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    username: str | None
    display_name: str | None


class FollowState(BaseModel):
    status: Literal["accepted", "pending"]


class PersonOut(BaseModel):
    """Pessoa em listas de pedidos, seguidores e seguindo (so o que a lista precisa)."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    username: str | None
    display_name: str | None


class PersonPage(BaseModel):
    items: list[PersonOut]
    next_cursor: str | None


class Relationship(BaseModel):
    following: Literal["none", "pending", "accepted"]
    follows_me: bool
    blocked_by_me: bool
    is_self: bool


class PublicProfile(BaseModel):
    """O que qualquer visitante autorizado ve. Nunca: e-mail, nascimento, fuso, estatisticas."""

    id: UUID
    username: str | None
    display_name: str | None
    bio: str | None
    avatar_file_id: UUID | None
    interests: list[str]
    followers_count: int
    following_count: int
    posts_count: int  # so os posts que o visitante pode ver
    relationship: Relationship
    visibility: Literal["private", "followers", "public"]
