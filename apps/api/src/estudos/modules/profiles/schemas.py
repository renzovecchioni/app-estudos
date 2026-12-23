from uuid import UUID

from pydantic import BaseModel, ConfigDict


class BlockedUser(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    username: str | None
    display_name: str | None
