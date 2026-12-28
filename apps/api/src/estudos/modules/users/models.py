from datetime import date
from uuid import UUID

from sqlalchemy import Date, ForeignKey, Index, String, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from estudos.core.db import Base, CreatedAtMixin, IdMixin


class User(IdMixin, CreatedAtMixin, Base):
    __tablename__ = "users"
    # `files.service.in_use` procura quem usa um arquivo como foto.
    __table_args__ = (
        Index("ix_users_avatar_file", "avatar_file_id"),
        Index(  # busca de usuarios da Rede (`ILIKE '%termo%'`)
            "ix_users_search_trgm",
            "search_text",
            postgresql_using="gin",
            postgresql_ops={"search_text": "gin_trgm_ops"},
        ),
    )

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
    # Rede: avatar (arquivo proprio), interesses livres e texto normalizado para a busca.
    # `use_alter`: `files.owner_id` aponta para `users`, entao esta FK fecha um ciclo.
    avatar_file_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("files.id", ondelete="SET NULL", use_alter=True, name="fk_users_avatar_file_id")
    )
    interests: Mapped[list] = mapped_column(JSONB, server_default=text("'[]'::jsonb"))
    search_text: Mapped[str | None] = mapped_column(String(400))
