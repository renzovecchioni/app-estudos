from uuid import UUID

from sqlalchemy import ForeignKey, Index, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from estudos.core.db import Base, CreatedAtMixin, IdMixin


class Question(IdMixin, CreatedAtMixin, Base):
    __tablename__ = "questions"
    # Contar questoes por assunto (cartoes e overview geral) sem ler a tabela.
    __table_args__ = (Index("ix_questions_topic_covering", "topic_id", "id"),)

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
    # Questao escrita pelo proprio usuario em materia propria; NULL = banco compartilhado.
    created_by: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), index=True
    )


class SavedQuestion(IdMixin, CreatedAtMixin, Base):
    """Questao guardada pelo usuario para rever depois (privada ao dono)."""

    __tablename__ = "saved_questions"
    __table_args__ = (
        UniqueConstraint("user_id", "question_id", name="saved_questions_user_id_question_id_key"),
    )

    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    question_id: Mapped[UUID] = mapped_column(ForeignKey("questions.id", ondelete="CASCADE"))
