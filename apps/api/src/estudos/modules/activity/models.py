from datetime import date
from uuid import UUID

from sqlalchemy import CheckConstraint, Date, ForeignKey, Integer
from sqlalchemy.orm import Mapped, mapped_column

from estudos.core.db import Base


class ActivityDay(Base):
    """Atividade de estudo de um dia local. local_date e gravado na escrita, com o fuso do
    momento, e nunca recalculado (mudar de fuso nao reescreve o passado)."""

    __tablename__ = "activity_days"
    __table_args__ = (
        CheckConstraint(
            "studied_seconds >= 0 AND questions_answered >= 0", name="ck_activity_days_nonneg"
        ),
    )

    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    local_date: Mapped[date] = mapped_column(Date, primary_key=True)
    studied_seconds: Mapped[int] = mapped_column(Integer, server_default="0", default=0)
    questions_answered: Mapped[int] = mapped_column(Integer, server_default="0", default=0)
