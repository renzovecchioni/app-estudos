from datetime import date
from uuid import UUID

from sqlalchemy import Date, ForeignKey, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from estudos.core.db import Base, CreatedAtMixin, IdMixin


class Subject(IdMixin, CreatedAtMixin, Base):
    """Disciplina. owner_id NULL = catalogo compartilhado; senao, criada pelo usuario."""

    __tablename__ = "subjects"

    owner_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(120))


class Topic(IdMixin, CreatedAtMixin, Base):
    __tablename__ = "topics"

    subject_id: Mapped[UUID] = mapped_column(
        ForeignKey("subjects.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(160))


class Enrollment(IdMixin, CreatedAtMixin, Base):
    """Estudo de uma disciplina por um usuario: data da prova e tempo diario."""

    __tablename__ = "enrollments"
    __table_args__ = (UniqueConstraint("user_id", "subject_id"),)

    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    subject_id: Mapped[UUID] = mapped_column(ForeignKey("subjects.id", ondelete="CASCADE"))
    exam_date: Mapped[date | None] = mapped_column(Date)
    daily_minutes: Mapped[int] = mapped_column(Integer, default=20)
