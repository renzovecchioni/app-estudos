from datetime import date

from sqlalchemy import Date, String
from sqlalchemy.orm import Mapped, mapped_column

from estudos.core.db import Base, CreatedAtMixin, IdMixin


class User(IdMixin, CreatedAtMixin, Base):
    __tablename__ = "users"

    email: Mapped[str] = mapped_column(String(320), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    # Guardada para o futuro fluxo de consentimento de menores (LGPD art. 14).
    birth_date: Mapped[date | None] = mapped_column(Date)
    # Perfil. Tudo opcional: o app e usavel sem preencher perfil (principio do produto).
    username: Mapped[str | None] = mapped_column(String(30), unique=True)  # sempre minusculo
    display_name: Mapped[str | None] = mapped_column(String(60))
    bio: Mapped[str | None] = mapped_column(String(280))
    timezone: Mapped[str] = mapped_column(String(64), server_default="America/Sao_Paulo")
    # Privacidade por padrao: o perfil so e publico se o proprio usuario (adulto) escolher.
    profile_visibility: Mapped[str] = mapped_column(String(16), server_default="private")
