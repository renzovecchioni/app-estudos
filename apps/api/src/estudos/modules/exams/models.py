from datetime import date
from uuid import UUID

from sqlalchemy import Date, ForeignKey, Index, String
from sqlalchemy.orm import Mapped, mapped_column

from estudos.core.db import Base, CreatedAtMixin, IdMixin


class Exam(IdMixin, CreatedAtMixin, Base):
    """Prova do usuario numa materia. Privada ao dono."""

    __tablename__ = "exams"
    __table_args__ = (Index("ix_exams_user_date", "user_id", "exam_date"),)

    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    subject_id: Mapped[UUID] = mapped_column(
        ForeignKey("subjects.id", ondelete="CASCADE"), index=True
    )
    title: Mapped[str] = mapped_column(String(80))
    exam_date: Mapped[date] = mapped_column(Date)
