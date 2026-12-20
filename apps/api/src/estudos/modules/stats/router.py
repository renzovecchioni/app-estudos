from fastapi import APIRouter
from sqlalchemy import Integer, and_, case, exists, func, select
from sqlalchemy.orm import aliased

from estudos.core.deps import CurrentUser, SessionDep
from estudos.modules.attempts.models import Attempt
from estudos.modules.mistakes.models import Mistake
from estudos.modules.questions.models import Question
from estudos.modules.stats.schemas import FirstTryRate, TopicStat
from estudos.modules.subjects.models import Subject, Topic

router = APIRouter(prefix="/stats", tags=["stats"])


@router.get("/topics", response_model=list[TopicStat])
async def topic_stats(user: CurrentUser, session: SessionDep):
    correct = func.sum(case((Attempt.is_correct, 1), else_=0))
    clean = func.sum(case((and_(Attempt.is_correct, ~Attempt.hint_used), 1), else_=0))
    rows = await session.execute(
        select(
            Topic.id, Topic.name, Subject.id, Subject.name, func.count(Attempt.id), correct, clean
        )
        .join(Subject, Topic.subject_id == Subject.id)
        .join(Question, Question.topic_id == Topic.id)
        .join(Attempt, Attempt.question_id == Question.id)
        .where(Attempt.user_id == user.id)
        .group_by(Topic.id, Topic.name, Subject.id, Subject.name)
        .order_by(Topic.name)
    )
    return [
        TopicStat(
            topic_id=tid,
            topic_name=name,
            subject_id=sid,
            subject_name=sname,
            attempts=n,
            correct=int(c),
            correct_without_hint=int(cl),
            accuracy=round(int(c) / n, 4),
        )
        for tid, name, sid, sname, n, c, cl in rows.all()
    ]


@router.get("/first-try-rate", response_model=FirstTryRate)
async def first_try_rate(user: CurrentUser, session: SessionDep):
    """Metrica-chave: acerto sem dica na 1a tentativa de questao inedita, em assunto
    onde o usuario ja tinha errado antes."""
    earlier = aliased(Attempt)
    had_mistake = exists().where(
        Mistake.user_id == user.id,
        Mistake.topic_id == Question.topic_id,
        Mistake.created_at < Attempt.created_at,
    )
    seen_before = exists().where(
        earlier.user_id == user.id,
        earlier.question_id == Attempt.question_id,
        earlier.created_at < Attempt.created_at,
    )
    row = (
        await session.execute(
            select(
                func.count(Attempt.id),
                func.coalesce(func.sum(case((Attempt.is_correct, 1), else_=0).cast(Integer)), 0),
            )
            .join(Question, Question.id == Attempt.question_id)
            .where(Attempt.user_id == user.id, ~Attempt.hint_used, had_mistake, ~seen_before)
        )
    ).one()
    total, correct = int(row[0]), int(row[1])
    return FirstTryRate(
        total=total, correct=correct, rate=round(correct / total, 4) if total else None
    )
