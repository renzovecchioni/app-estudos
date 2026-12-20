from datetime import date
from uuid import UUID

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator


def _not_future(v: date | None) -> date | None:
    if v is not None and v > date.today():
        raise ValueError("data de nascimento no futuro")
    return v


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    email: EmailStr
    birth_date: date | None


class UserUpdate(BaseModel):
    birth_date: date | None = None

    _check = field_validator("birth_date")(_not_future)


class RegisterIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    birth_date: date | None = None

    _check = field_validator("birth_date")(_not_future)
