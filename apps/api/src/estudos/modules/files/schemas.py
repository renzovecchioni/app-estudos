from uuid import UUID

from pydantic import BaseModel


class FileOut(BaseModel):
    id: UUID
    mime: str
    size_bytes: int


class FileLink(BaseModel):
    path: str
    expires_in: int
