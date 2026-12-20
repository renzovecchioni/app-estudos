from uuid import UUID

from sqlalchemy import ForeignKey, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from estudos.core.db import Base, CreatedAtMixin, IdMixin


class Question(IdMixin, CreatedAtMixin, Base):
    __tablename__ = "questions"

    topic_id: Mapped[UUID] = mapped_column(ForeignKey("topics.id", ondelete="CASCADE"), index=True)
    statement: Mapped[str] = mapped_column(Text)
    choices: Mapped[list[str]] = mapped_column(JSONB)
    correct_answer: Mapped[str] = mapped_column(String(500))
    short_solution: Mapped[str] = mapped_column(Text)
    # Opcional: a solucao detalhada ainda nao existe para todas as questoes importadas.
    step_solution: Mapped[str | None] = mapped_column(Text)
    # Origem e licenca sao obrigatorias para rastrear direitos autorais (decisao em aberto #6).
    source: Mapped[str] = mapped_column(String(200))
    license: Mapped[str | None] = mapped_column(String(100))
