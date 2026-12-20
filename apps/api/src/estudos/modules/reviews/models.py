from datetime import datetime
from uuid import UUID

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from estudos.core.db import Base, IdMixin


class Review(IdMixin, Base):
    """Revisao espacada por assunto (um registro por usuario e assunto)."""

    __tablename__ = "reviews"
    __table_args__ = (UniqueConstraint("user_id", "topic_id"),)

    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    topic_id: Mapped[UUID] = mapped_column(ForeignKey("topics.id", ondelete="CASCADE"))
    due_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    stage: Mapped[int] = mapped_column(Integer, default=0)
    last_result_ok: Mapped[bool] = mapped_column(Boolean)
