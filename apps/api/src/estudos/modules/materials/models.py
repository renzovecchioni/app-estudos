from uuid import UUID

from sqlalchemy import CheckConstraint, ForeignKey, Index, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from estudos.core.db import Base, CreatedAtMixin, IdMixin


class Material(IdMixin, CreatedAtMixin, Base):
    """Item da biblioteca pessoal de uma materia. Privado ao dono (sempre filtrar por user_id)."""

    __tablename__ = "materials"
    __table_args__ = (
        CheckConstraint("kind IN ('note','link','pdf','image')", name="ck_materials_kind"),
        Index("ix_materials_user_subject", "user_id", "subject_id"),
    )

    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    subject_id: Mapped[UUID] = mapped_column(ForeignKey("subjects.id", ondelete="CASCADE"))
    kind: Mapped[str] = mapped_column(String(10))
    title: Mapped[str] = mapped_column(String(200))
    body: Mapped[str | None] = mapped_column(Text)
    url: Mapped[str | None] = mapped_column(String(2000))
    # Se a linha de `files` sumir, o material continua existindo, so sem anexo.
    file_id: Mapped[UUID | None] = mapped_column(ForeignKey("files.id", ondelete="SET NULL"))


class Flashcard(IdMixin, CreatedAtMixin, Base):
    """Cartao de estudo manual (frente/verso). Sem repeticao espacada nesta fase."""

    __tablename__ = "flashcards"
    __table_args__ = (Index("ix_flashcards_user_subject", "user_id", "subject_id"),)

    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    subject_id: Mapped[UUID] = mapped_column(ForeignKey("subjects.id", ondelete="CASCADE"))
    front: Mapped[str] = mapped_column(Text)
    back: Mapped[str] = mapped_column(Text)
