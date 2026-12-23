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
