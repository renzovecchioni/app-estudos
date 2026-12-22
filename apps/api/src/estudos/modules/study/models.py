from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from estudos.core.db import Base, CreatedAtMixin, IdMixin


class StudySession(IdMixin, CreatedAtMixin, Base):
    """Tempo de estudo concluido numa materia. Privada ao dono."""

    __tablename__ = "study_sessions"
    __table_args__ = (
        UniqueConstraint("user_id", "client_id", name="study_sessions_user_id_client_id_key"),
        Index("ix_study_sessions_user_started", "user_id", "started_at"),
        CheckConstraint(
            "method IN ('free', 'pomodoro', 'custom')", name="ck_study_sessions_method"
        ),
        CheckConstraint(
            "planned_seconds IS NULL OR planned_seconds > 0", name="ck_study_sessions_planned"
        ),
        CheckConstraint("interruptions >= 0", name="ck_study_sessions_interruptions"),
    )

    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    subject_id: Mapped[UUID] = mapped_column(
        ForeignKey("subjects.id", ondelete="CASCADE"), index=True
    )
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    ended_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    studied_seconds: Mapped[int] = mapped_column(Integer)
    method: Mapped[str] = mapped_column(String(20), server_default="free")
    goal: Mapped[str | None] = mapped_column(String(140))
    planned_seconds: Mapped[int | None] = mapped_column(Integer)
    interruptions: Mapped[int] = mapped_column(Integer, server_default="0", default=0)
    # Gerado pelo app: reenviar a mesma sessao nao duplica as horas.
    client_id: Mapped[UUID] = mapped_column()
