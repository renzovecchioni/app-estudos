from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    SmallInteger,
    String,
    Text,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from estudos.core.db import Base, CreatedAtMixin, IdMixin

CATEGORIES = "('enem','vestibular','concurso','faculdade','escola','idiomas','tecnologia','outro')"
REACTION_CODES = "('like','heart','laugh','party','think','check')"


class Community(IdMixin, CreatedAtMixin, Base):
    """Comunidade de estudo. Apagar e logico (`deleted_at`); a visibilidade nunca muda."""

    __tablename__ = "communities"
    __table_args__ = (
        CheckConstraint("visibility IN ('public','private')", name="ck_communities_visibility"),
        CheckConstraint(
            "join_policy IN ('open','approval','invite')", name="ck_communities_join_policy"
        ),
        # Privada so entra por convite; publica entra livremente ou com aprovacao.
        CheckConstraint(
            "(visibility = 'private' AND join_policy = 'invite')"
            " OR (visibility = 'public' AND join_policy IN ('open','approval'))",
            name="ck_communities_policy_matches",
        ),
        CheckConstraint(f"category IN {CATEGORIES}", name="ck_communities_category"),
        Index(
            "ix_communities_search_trgm",
            "search_text",
            postgresql_using="gin",
            postgresql_ops={"search_text": "gin_trgm_ops"},
        ),
        Index("ix_communities_visibility_deleted", "visibility", "deleted_at"),
        Index("ix_communities_image_file", "image_file_id"),  # `files.service.in_use`
    )

    name: Mapped[str] = mapped_column(String(60))
    description: Mapped[str | None] = mapped_column(String(500))
    category: Mapped[str] = mapped_column(String(12))
    visibility: Mapped[str] = mapped_column(String(7))
    join_policy: Mapped[str] = mapped_column(String(8))
    image_file_id: Mapped[UUID | None] = mapped_column(ForeignKey("files.id", ondelete="SET NULL"))
    created_by: Mapped[UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    # Nome normalizado (minusculo, sem acento) para a busca por similaridade.
    search_text: Mapped[str | None] = mapped_column(String(200))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class CommunityMember(Base):
    __tablename__ = "community_members"
    __table_args__ = (
        CheckConstraint("role IN ('admin','moderator','member')", name="ck_cm_role"),
        CheckConstraint("status IN ('active','pending','banned')", name="ck_cm_status"),
        Index("ix_cm_user_status", "user_id", "status"),
        Index("ix_cm_community_status_role", "community_id", "status", "role"),
        # Os banidos de todas as comunidades (`social.visibility.author_banned_from_community`).
        Index("ix_cm_status_community_user", "status", "community_id", "user_id"),
    )

    community_id: Mapped[UUID] = mapped_column(
        ForeignKey("communities.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    role: Mapped[str] = mapped_column(String(10))
    status: Mapped[str] = mapped_column(String(7))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Invitation(IdMixin, CreatedAtMixin, Base):
    """Convite por `username` para uma comunidade (so um pendente por convidado)."""

    __tablename__ = "invitations"
    __table_args__ = (
        CheckConstraint(
            "status IN ('pending','accepted','declined','revoked')", name="ck_invitations_status"
        ),
        CheckConstraint("inviter_id <> invitee_id", name="ck_invitations_not_self"),
        Index(
            "uq_invitations_one_pending",
            "community_id",
            "invitee_id",
            unique=True,
            postgresql_where=text("status = 'pending'"),
        ),
        Index("ix_invitations_invitee_status", "invitee_id", "status"),
    )

    community_id: Mapped[UUID] = mapped_column(ForeignKey("communities.id", ondelete="CASCADE"))
    inviter_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    invitee_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    status: Mapped[str] = mapped_column(String(8))
    responded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Channel(IdMixin, CreatedAtMixin, Base):
    """Canal de uma comunidade. `name_key` e o nome normalizado, unico entre os nao apagados."""

    __tablename__ = "channels"
    __table_args__ = (
        CheckConstraint("visibility IN ('public','private')", name="ck_channels_visibility"),
        Index(
            "uq_channels_name",
            "community_id",
            "name_key",
            unique=True,
            postgresql_where=text("deleted_at IS NULL"),
        ),
    )

    community_id: Mapped[UUID] = mapped_column(ForeignKey("communities.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(40))
    name_key: Mapped[str] = mapped_column(String(40))
    topic: Mapped[str | None] = mapped_column(String(200))
    visibility: Mapped[str] = mapped_column(String(7))
    created_by: Mapped[UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ChannelMember(Base):
    """Quem le um canal privado."""

    __tablename__ = "channel_members"

    channel_id: Mapped[UUID] = mapped_column(
        ForeignKey("channels.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Message(IdMixin, CreatedAtMixin, Base):
    """Mensagem de canal. Apagar e logico; `hidden_at` vem da moderacao."""

    __tablename__ = "messages"
    __table_args__ = (
        Index(
            "ix_messages_channel_created",
            "channel_id",
            text("created_at DESC"),
            text("id DESC"),
        ),
        Index("ix_messages_author", "author_id"),  # contagem de 24 h a cada envio
    )

    channel_id: Mapped[UUID] = mapped_column(ForeignKey("channels.id", ondelete="CASCADE"))
    author_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    body: Mapped[str | None] = mapped_column(Text)
    reply_to_id: Mapped[UUID | None] = mapped_column(ForeignKey("messages.id", ondelete="SET NULL"))
    question_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("questions.id", ondelete="SET NULL")
    )
    hidden_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_by: Mapped[UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))


class MessageAttachment(Base):
    __tablename__ = "message_attachments"

    message_id: Mapped[UUID] = mapped_column(
        ForeignKey("messages.id", ondelete="CASCADE"), primary_key=True
    )
    position: Mapped[int] = mapped_column(SmallInteger, primary_key=True, autoincrement=False)
    # Sem CASCADE: o arquivo de uma mensagem nao pode ser apagado enquanto ela o usa. A checagem
    # e adiada para o fim da transacao porque, na cascata de usuario, o Postgres avalia a
    # remocao do arquivo antes de apagar as mensagens (e seus anexos) do mesmo usuario.
    # Um arquivo so anexa a uma mensagem.
    file_id: Mapped[UUID] = mapped_column(
        ForeignKey("files.id", deferrable=True, initially="DEFERRED"), unique=True
    )


class MessageReaction(Base):
    __tablename__ = "message_reactions"
    __table_args__ = (CheckConstraint(f"code IN {REACTION_CODES}", name="ck_reactions_code"),)

    message_id: Mapped[UUID] = mapped_column(
        ForeignKey("messages.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    code: Mapped[str] = mapped_column(String(8), primary_key=True)


class MessageMention(Base):
    __tablename__ = "message_mentions"

    message_id: Mapped[UUID] = mapped_column(
        ForeignKey("messages.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
