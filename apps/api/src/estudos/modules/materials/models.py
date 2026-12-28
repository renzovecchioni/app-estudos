from uuid import UUID

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    ForeignKey,
    Index,
    SmallInteger,
    String,
    Text,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from estudos.core.db import Base, CreatedAtMixin, IdMixin


class Material(IdMixin, CreatedAtMixin, Base):
    """Item da biblioteca pessoal de uma materia. Privado ao dono (sempre filtrar por user_id)."""

    __tablename__ = "materials"
    __table_args__ = (
        CheckConstraint(
            "kind IN ('note','link','pdf','image','mindmap','exercises')", name="ck_materials_kind"
        ),
        Index("ix_materials_user_subject", "user_id", "subject_id"),
        Index("ix_materials_file", "file_id"),  # `files.service.in_use` e a FK no DELETE
        CheckConstraint(
            "origin IN ('own','post','message','ai','recording')", name="ck_materials_origin"
        ),
        # Um material por anexo do post (posicao); salvar de novo na mesma materia nao duplica.
        Index(
            "uq_materials_post_per_subject",
            "user_id",
            "source_post_id",
            "subject_id",
            "source_position",
            unique=True,
            postgresql_where=text("source_post_id IS NOT NULL"),
        ),
        # Sem posicao, a linha escaparia do indice unico (NULL nao colide com NULL).
        CheckConstraint(
            "source_post_id IS NULL OR source_position IS NOT NULL",
            name="ck_materials_source_position",
        ),
        # Material salvo de mensagem de canal: mesma regra do post, em indice proprio.
        Index(
            "uq_materials_message_per_subject",
            "user_id",
            "source_message_id",
            "subject_id",
            "source_position",
            unique=True,
            postgresql_where=text("source_message_id IS NOT NULL"),
        ),
        CheckConstraint(
            "source_message_id IS NULL OR source_position IS NOT NULL",
            name="ck_materials_message_position",
        ),
        # Nota salva de uma resposta do Tutor: um material por (mensagem, materia).
        Index(
            "uq_materials_ai_message_per_subject",
            "source_ai_message_id",
            "subject_id",
            unique=True,
            postgresql_where=text("source_ai_message_id IS NOT NULL"),
        ),
        # A copia vem de um post ou de uma mensagem, nunca dos dois.
        CheckConstraint(
            "source_post_id IS NULL OR source_message_id IS NULL",
            name="ck_materials_one_source",
        ),
    )

    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    subject_id: Mapped[UUID] = mapped_column(ForeignKey("subjects.id", ondelete="CASCADE"))
    kind: Mapped[str] = mapped_column(String(10))
    title: Mapped[str] = mapped_column(String(200))
    body: Mapped[str | None] = mapped_column(Text)
    url: Mapped[str | None] = mapped_column(String(2000))
    # Se a linha de `files` sumir, o material continua existindo, so sem anexo.
    file_id: Mapped[UUID | None] = mapped_column(ForeignKey("files.id", ondelete="SET NULL"))
    # Material salvo da rede: guarda de onde veio (o post pode sumir, a copia fica).
    origin: Mapped[str] = mapped_column(String(10), server_default="own")
    source_post_id: Mapped[UUID | None] = mapped_column(ForeignKey("posts.id", ondelete="SET NULL"))
    source_message_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("messages.id", ondelete="SET NULL")
    )
    source_label: Mapped[str | None] = mapped_column(String(100))
    # Posicao do anexo no post ou na mensagem (0 a 3); a nota de um post sem anexo usa 0.
    source_position: Mapped[int | None] = mapped_column(SmallInteger)
    # Resposta do Tutor de onde a nota veio; apagar a conversa solta o vinculo, a nota fica.
    source_ai_message_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("ai_messages.id", ondelete="SET NULL", name="fk_materials_source_ai_message")
    )
    # Gerado pela IA (Fase 6): o app mostra o selo "Gerado por IA".
    ai_generated: Mapped[bool] = mapped_column(Boolean, server_default="false")


class Flashcard(IdMixin, CreatedAtMixin, Base):
    """Cartao de estudo manual (frente/verso). Sem repeticao espacada nesta fase."""

    __tablename__ = "flashcards"
    __table_args__ = (Index("ix_flashcards_user_subject", "user_id", "subject_id"),)

    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    subject_id: Mapped[UUID] = mapped_column(ForeignKey("subjects.id", ondelete="CASCADE"))
    front: Mapped[str] = mapped_column(Text)
    back: Mapped[str] = mapped_column(Text)
    ai_generated: Mapped[bool] = mapped_column(Boolean, server_default="false")
