from uuid import UUID

from sqlalchemy import Boolean, CheckConstraint, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from estudos.core.db import Base


class UserSettings(Base):
    """Preferencias do usuario. Sem linha = padroes (nada e criado so por abrir o app)."""

    __tablename__ = "user_settings"
    __table_args__ = (
        CheckConstraint("daily_goal_minutes BETWEEN 5 AND 600", name="ck_user_settings_goal"),
        CheckConstraint(
            "reminder_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'",
            name="ck_user_settings_reminder_time",
        ),
    )

    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    daily_goal_minutes: Mapped[int] = mapped_column(Integer, server_default="20", default=20)
    streak_enabled: Mapped[bool] = mapped_column(Boolean, server_default="false", default=False)
    reminders_enabled: Mapped[bool] = mapped_column(Boolean, server_default="false", default=False)
    reminder_time: Mapped[str] = mapped_column(String(5), server_default="19:00", default="19:00")
