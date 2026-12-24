from uuid import UUID

from sqlalchemy import CheckConstraint, ForeignKey, Index, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from estudos.core.db import Base, CreatedAtMixin, IdMixin


class Report(IdMixin, CreatedAtMixin, Base):
    """Denuncia de conteudo ou usuario. Nunca e lida pelas rotas do app, so por operador."""

    __tablename__ = "reports"
    __table_args__ = (
        CheckConstraint(
            "target_type IN ('post', 'comment', 'user', 'message')", name="ck_reports_target_type"
        ),
        CheckConstraint(
            "reason IN ('spam', 'abuso', 'inadequado', 'menor', 'outro')", name="ck_reports_reason"
        ),
        CheckConstraint("status IN ('open', 'dismissed', 'actioned')", name="ck_reports_status"),
        UniqueConstraint(
            "reporter_id", "target_type", "target_id", name="uq_reports_reporter_target"
        ),
        Index("ix_reports_target", "target_type", "target_id"),
    )

    reporter_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    # Sem FK: o alvo pode ser post, comentario, usuario ou mensagem (e a denuncia sobrevive a ele).
    target_type: Mapped[str] = mapped_column(String(10))
    target_id: Mapped[UUID] = mapped_column()
    reason: Mapped[str] = mapped_column(String(16))
    details: Mapped[str | None] = mapped_column(String(500))
    status: Mapped[str] = mapped_column(String(10), server_default="open")
