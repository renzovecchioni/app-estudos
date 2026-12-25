"""Consultas de leitura do caderno de erros usadas por outros modulos."""

from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.modules.attempts.models import Attempt
from estudos.modules.mistakes.models import Mistake
from estudos.modules.questions.models import Question
from estudos.modules.subjects.models import Topic
from estudos.modules.users.models import User


async def recent_statements(
    session: AsyncSession, user: User, subject_id: UUID, limit: int
) -> list[str]:
    """Enunciados das questoes que o usuario errou mais recentemente NESTA materia.

    Uma questao errada varias vezes conta uma vez (pelo erro mais recente). So leitura.
    """
    last_error = func.max(Mistake.created_at).label("last_error")
    rows = await session.execute(
        select(Question.statement)
        .select_from(Mistake)
        .join(Attempt, Mistake.attempt_id == Attempt.id)
        .join(Question, Attempt.question_id == Question.id)
        .join(Topic, Mistake.topic_id == Topic.id)
        .where(Mistake.user_id == user.id, Topic.subject_id == subject_id)
        .group_by(Question.id, Question.statement)
        .order_by(last_error.desc(), Question.id)
        .limit(limit)
    )
    return [statement for (statement,) in rows]
