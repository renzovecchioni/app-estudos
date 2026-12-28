from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    Text,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from estudos.core.db import Base, CreatedAtMixin, IdMixin

POST_KINDS = "('text','doubt','question','summary','material','achievement','routine')"


class Post(IdMixin, CreatedAtMixin, Base):
    """Publicacao na rede. Apagar e logico (`deleted_at`); `hidden_at` vem da moderacao."""

    __tablename__ = "posts"
    __table_args__ = (
        CheckConstraint(f"kind IN {POST_KINDS}", name="ck_posts_kind"),
        CheckConstraint("visibility IN ('public', 'followers')", name="ck_posts_visibility"),
        Index(
            "uq_posts_author_client",
            "author_id",
            "client_id",
            unique=True,
            postgresql_where=text("client_id IS NOT NULL"),
        ),
        Index(
            "ix_posts_author_created",
            "author_id",
            text("created_at DESC"),
            text("id DESC"),
        ),
        Index("ix_posts_created", text("created_at DESC"), text("id DESC")),
        Index("ix_posts_community_created", "community_id", text("created_at DESC")),
        Index(
            "ix_posts_search_trgm",
            "search_text",
            postgresql_using="gin",
            postgresql_ops={"search_text": "gin_trgm_ops"},
        ),
    )

    author_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    kind: Mapped[str] = mapped_column(String(16))
    title: Mapped[str | None] = mapped_column(String(120))
    body: Mapped[str | None] = mapped_column(Text)
    visibility: Mapped[str] = mapped_column(String(16))
    subject_id: Mapped[UUID | None] = mapped_column(ForeignKey("subjects.id", ondelete="SET NULL"))
    topic_id: Mapped[UUID | None] = mapped_column(ForeignKey("topics.id", ondelete="SET NULL"))
    # Comunidade escolhida ao publicar (nula na Rede comum); apagar a comunidade solta o post.
    community_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("communities.id", ondelete="SET NULL")
    )
    # Questao do post (enunciado, alternativas, gabarito) e retrato da conquista.
    question: Mapped[dict | None] = mapped_column(JSONB)
    achievement: Mapped[dict | None] = mapped_column(JSONB)
    # Texto normalizado (minusculo, sem acento) para a busca por similaridade.
    search_text: Mapped[str | None] = mapped_column(String(400))
    # Publicado a partir de uma resposta da IA (Fase 6): o feed mostra o aviso.
    ai_generated: Mapped[bool] = mapped_column(Boolean, server_default="false")
    # Chave de idempotencia escolhida pelo app: repetir o envio devolve este post.
    client_id: Mapped[UUID | None] = mapped_column()
    hidden_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PostAttachment(Base):
    __tablename__ = "post_attachments"

    post_id: Mapped[UUID] = mapped_column(
        ForeignKey("posts.id", ondelete="CASCADE"), primary_key=True
    )
    position: Mapped[int] = mapped_column(SmallInteger, primary_key=True, autoincrement=False)
    # Um arquivo so anexa a um post.
    file_id: Mapped[UUID] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"), unique=True)


class PostSupport(Base):
    """Apoio (curtida) de um usuario a um post."""

    __tablename__ = "post_supports"
    # A chave primaria comeca por `user_id`: contar por post precisa do proprio indice.
    __table_args__ = (Index("ix_post_supports_post", "post_id"),)

    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    post_id: Mapped[UUID] = mapped_column(
        ForeignKey("posts.id", ondelete="CASCADE"), primary_key=True
    )


class PostAnswer(Base):
    """Primeira (e unica) resposta de um usuario a uma questao publicada num post."""

    __tablename__ = "post_answers"
    __table_args__ = (Index("ix_post_answers_post", "post_id"),)

    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    post_id: Mapped[UUID] = mapped_column(
        ForeignKey("posts.id", ondelete="CASCADE"), primary_key=True
    )
    choice_index: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class SavedPost(Base):
    __tablename__ = "saved_posts"

    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    post_id: Mapped[UUID] = mapped_column(
        ForeignKey("posts.id", ondelete="CASCADE"), primary_key=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Comment(IdMixin, CreatedAtMixin, Base):
    """Comentario de um post; um nivel de resposta (`parent_id`)."""

    __tablename__ = "comments"
    __table_args__ = (
        CheckConstraint("mark IN ('helpful', 'accepted')", name="ck_comments_mark"),
        # No maximo uma solucao aceita por post.
        Index(
            "uq_comments_one_accepted",
            "post_id",
            unique=True,
            postgresql_where=text("mark = 'accepted'"),
        ),
        Index("ix_comments_post_created", "post_id", "created_at"),
        # Respostas de um topo, na ordem da lista.
        Index("ix_comments_parent_created", "parent_id", "created_at", "id"),
    )

    post_id: Mapped[UUID] = mapped_column(ForeignKey("posts.id", ondelete="CASCADE"))
    author_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    parent_id: Mapped[UUID | None] = mapped_column(ForeignKey("comments.id", ondelete="CASCADE"))
    body: Mapped[str] = mapped_column(Text)
    mark: Mapped[str | None] = mapped_column(String(10))
    hidden_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
