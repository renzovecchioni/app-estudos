import re
from datetime import date
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, EmailStr, Field, computed_field, field_validator

from estudos.modules.users.policy import is_restricted_minor

USERNAME_RE = re.compile(r"^[a-z0-9_]{3,30}$")
Visibility = Literal["private", "followers", "public"]


def _not_future(v: date | None) -> date | None:
    if v is not None and v > date.today():
        raise ValueError("data de nascimento no futuro")
    return v


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    email: EmailStr
    birth_date: date | None
    username: str | None
    display_name: str | None
    bio: str | None
    timezone: str
    profile_visibility: Visibility

    @computed_field
    @property
    def is_restricted_minor(self) -> bool:
        return is_restricted_minor(self.birth_date)


class UserUpdate(BaseModel):
    """Campos ausentes nao mudam; `null` limpa username, display_name, bio e birth_date."""

    birth_date: date | None = None
    username: str | None = None
    display_name: str | None = None
    bio: str | None = None
    timezone: str | None = None
    profile_visibility: Visibility | None = None

    _check = field_validator("birth_date")(_not_future)

    @field_validator("username")
    @classmethod
    def _username(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip().lower()
        if not USERNAME_RE.fullmatch(v):
            raise ValueError("username: 3 a 30 letras minusculas, numeros ou _")
        return v

    @field_validator("display_name")
    @classmethod
    def _display_name(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip()
        if not 1 <= len(v) <= 60:
            raise ValueError("nome de exibicao: 1 a 60 caracteres")
        return v

    @field_validator("bio")
    @classmethod
    def _bio(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip()
        if len(v) > 280:
            raise ValueError("bio: no maximo 280 caracteres")
        return v

    @field_validator("timezone", "profile_visibility")
    @classmethod
    def _not_null(cls, v):
        if v is None:
            raise ValueError("nao pode ser nulo")
        return v

    @field_validator("timezone")
    @classmethod
    def _timezone(cls, v: str) -> str:
        try:
            ZoneInfo(v)
        except (ZoneInfoNotFoundError, ValueError, OSError):
            raise ValueError("fuso horario invalido") from None
        return v


class RegisterIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    birth_date: date | None = None

    _check = field_validator("birth_date")(_not_future)
