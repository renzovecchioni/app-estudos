"""Consultas de leitura da aba Aprender. Definicoes das metricas: ADR 0006."""

from datetime import date, datetime, time, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import HTTPException, status
from sqlalchemy import Date, String, and_, case, cast, distinct, exists, func, literal, select
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.modules.activity.models import ActivityDay
from estudos.modules.attempts.models import Attempt
from estudos.modules.exams.service import next_exams_subquery
from estudos.modules.learn.schemas import (
    AttemptItem,
    FirstTry,
    GlobalOverview,
    GoalCompliance,
    Period,
    Scope,
    ScopedQuestion,
    Series,
    SeriesPoint,
    SubjectCard,
    SubjectLine,
    SubjectOverview,
    TopicOverview,
)
from estudos.modules.questions.models import Question, SavedQuestion
from estudos.modules.settings.service import get_settings
from estudos.modules.study.models import StudySession
from estudos.modules.subjects.models import Enrollment, Subject, Topic
from estudos.modules.users.clock import local_today
from estudos.modules.users.models import User


async def subject_cards(session: AsyncSession, user: User) -> list[SubjectCard]:
    rows = (
        await session.execute(
            select(Enrollment, Subject)
            .join(Subject, Enrollment.subject_id == Subject.id)
            .where(Enrollment.user_id == user.id)
            .order_by(Subject.name)
        )
    ).all()
    if not rows:
        return []
    ids = [subject.id for _, subject in rows]

    topic_counts = dict(
        (
            await session.execute(
                select(Topic.subject_id, func.count(Topic.id))
                .where(Topic.subject_id.in_(ids))
                .group_by(Topic.subject_id)
            )
        ).all()
    )
    question_counts = dict(
        (
            await session.execute(
                select(Topic.subject_id, func.count(Question.id))
                .join(Question, Question.topic_id == Topic.id)
                .where(Topic.subject_id.in_(ids))
                .group_by(Topic.subject_id)
            )
        ).all()
    )
    attempts: dict[UUID, tuple[int, int, int]] = {
        sid: (answered, correct, mastered)
        for sid, answered, correct, mastered in (
            await session.execute(
                select(
                    Topic.subject_id,
                    func.count(Attempt.id),
                    func.coalesce(func.sum(case((Attempt.is_correct, 1), else_=0)), 0),
                    func.count(distinct(Attempt.question_id)).filter(Attempt.is_correct),
                )
                .join(Question, Question.topic_id == Topic.id)
                .join(Attempt, Attempt.question_id == Question.id)
                .where(Topic.subject_id.in_(ids), Attempt.user_id == user.id)
                .group_by(Topic.subject_id)
            )
        ).all()
    }
    seconds = dict(
        (
            await session.execute(
                select(StudySession.subject_id, func.sum(StudySession.studied_seconds))
                .where(StudySession.user_id == user.id, StudySession.subject_id.in_(ids))
                .group_by(StudySession.subject_id)
            )
        ).all()
    )

    nxt = next_exams_subquery(user.id, local_today(user))
    next_exam_dates = dict((await session.execute(select(nxt.c.subject_id, nxt.c.exam_date))).all())

    cards = []
    for enrollment, subject in rows:
        answered, correct, mastered = attempts.get(subject.id, (0, 0, 0))
        total_questions = question_counts.get(subject.id, 0)
        cards.append(
            SubjectCard(
                subject_id=subject.id,
                name=subject.name,
                is_catalog=subject.owner_id is None,
                exam_date=next_exam_dates.get(subject.id),
                daily_minutes=enrollment.daily_minutes,
                topic_count=topic_counts.get(subject.id, 0),
                studied_seconds=int(seconds.get(subject.id, 0)),
                answered=answered,
                correct=int(correct),
                accuracy=int(correct) / answered if answered else None,
                progress=mastered / total_questions if total_questions else None,
            )
        )
    return cards


_PERIOD_DAYS = {"week": 7, "month": 30}


def _ratio(num: int, den: int) -> float | None:
    return num / den if den else None


def _window(user: User, period: Period, now: datetime):
    """(fuso, hoje local, dias do periodo, 1o dia local, inicio como instante) — ADR 0006."""
    tz = ZoneInfo(user.timezone)
    today = now.astimezone(tz).date()
    days = _PERIOD_DAYS.get(period)
    start_date = today - timedelta(days=days - 1) if days else None
    window_start = datetime.combine(start_date, time.min, tzinfo=tz) if start_date else None
    return tz, today, days, start_date, window_start


async def _last_7d_seconds(session: AsyncSession, user: User, subject_cond, today: date) -> int:
    """Segundos estudados nos ultimos 7 dias locais (hoje e os 6 anteriores)."""
    local_day = cast(func.timezone(literal(user.timezone, String), StudySession.started_at), Date)
    total = await session.scalar(
        select(func.coalesce(func.sum(StudySession.studied_seconds), 0)).where(
            StudySession.user_id == user.id,
            subject_cond,
            local_day >= today - timedelta(days=6),
        )
    )
    return int(total)


async def global_last_7d_seconds(session: AsyncSession, user: User, today: date) -> int:
    """Os "ultimos 7 dias" da visao geral (materias matriculadas): o numero das estatisticas."""
    enrolled = select(Enrollment.subject_id).where(Enrollment.user_id == user.id)
    return await _last_7d_seconds(session, user, StudySession.subject_id.in_(enrolled), today)


async def _hours(
    session: AsyncSession,
    user: User,
    subject_cond,
    today: date,
    days: int | None,
    start_date: date | None,
) -> tuple[int, int, Series]:
    """Horas estudadas das materias filtradas por `subject_cond`: total, ultimos 7 dias
    (ambos ignoram o periodo) e a serie do periodo. Dias no fuso do usuario."""
    local_ts = func.timezone(literal(user.timezone, String), StudySession.started_at)
    local_day = cast(local_ts, Date)
    base = (StudySession.user_id == user.id, subject_cond)
    total_seconds = await session.scalar(
        select(func.coalesce(func.sum(StudySession.studied_seconds), 0)).where(*base)
    )
    last_7d = await _last_7d_seconds(session, user, subject_cond, today)
    if days:
        by_day = dict(
            (
                await session.execute(
                    select(local_day, func.sum(StudySession.studied_seconds))
                    .where(*base, local_day >= start_date)
                    .group_by(local_day)
                )
            ).all()
        )
        points = [
            SeriesPoint(date=d.isoformat(), seconds=int(by_day.get(d, 0)))
            for d in (start_date + timedelta(days=i) for i in range(days))
        ]
        return int(total_seconds), int(last_7d), Series(granularity="day", points=points)
    month_bucket = cast(func.date_trunc("month", local_ts), Date)
    by_month = dict(
        (
            await session.execute(
                select(month_bucket, func.sum(StudySession.studied_seconds))
                .where(*base)
                .group_by(month_bucket)
            )
        ).all()
    )
    points = []
    if by_month:
        cursor = min(by_month)
        last = today.replace(day=1)
        while cursor <= last:
            points.append(
                SeriesPoint(date=cursor.isoformat(), seconds=int(by_month.get(cursor, 0)))
            )
            cursor = _next_month(cursor)
    return int(total_seconds), int(last_7d), Series(granularity="month", points=points)


async def build_overview(
    session: AsyncSession, user: User, subject: Subject, period: Period, now: datetime
) -> SubjectOverview:
    """Indicadores reais de uma materia. Periodos em dias locais do usuario (ADR 0006)."""
    _, today, days, start_date, window_start = _window(user, period, now)

    # --- tentativas -------------------------------------------------------
    nth = (
        func.row_number()
        .over(partition_by=Attempt.question_id, order_by=(Attempt.created_at, Attempt.id))
        .label("nth")
    )
    ranked = (
        select(
            Topic.id.label("topic_id"),
            Attempt.is_correct.label("is_correct"),
            Attempt.created_at.label("created_at"),
            nth,
        )
        .join(Question, Question.topic_id == Topic.id)
        .join(Attempt, Attempt.question_id == Question.id)
        .where(Topic.subject_id == subject.id, Attempt.user_id == user.id)
        .subquery()
    )
    stats_q = select(
        ranked.c.topic_id,
        func.count().label("answered"),
        func.count().filter(ranked.c.is_correct).label("correct"),
        func.count().filter(ranked.c.nth == 1).label("first_total"),
        func.count().filter(ranked.c.nth == 1, ranked.c.is_correct).label("first_correct"),
    ).group_by(ranked.c.topic_id)
    if window_start is not None:
        stats_q = stats_q.where(ranked.c.created_at >= window_start)
    per_topic = {row.topic_id: row for row in (await session.execute(stats_q)).all()}

    # progresso: questoes distintas ja acertadas alguma vez (ignora o periodo)
    mastered = dict(
        (
            await session.execute(
                select(Topic.id, func.count(distinct(Attempt.question_id)))
                .join(Question, Question.topic_id == Topic.id)
                .join(Attempt, Attempt.question_id == Question.id)
                .where(
                    Topic.subject_id == subject.id,
                    Attempt.user_id == user.id,
                    Attempt.is_correct,
                )
                .group_by(Topic.id)
            )
        ).all()
    )
    question_counts = dict(
        (
            await session.execute(
                select(Topic.id, func.count(Question.id))
                .join(Question, Question.topic_id == Topic.id)
                .where(Topic.subject_id == subject.id)
                .group_by(Topic.id)
            )
        ).all()
    )
    topics = []
    for topic in (
        await session.scalars(
            select(Topic).where(Topic.subject_id == subject.id).order_by(Topic.name)
        )
    ).all():
        row = per_topic.get(topic.id)
        answered = row.answered if row else 0
        correct = row.correct if row else 0
        topics.append(
            TopicOverview(
                topic_id=topic.id,
                name=topic.name,
                answered=answered,
                correct=correct,
                accuracy=_ratio(correct, answered),
                progress=_ratio(mastered.get(topic.id, 0), question_counts.get(topic.id, 0)),
            )
        )
    answered = sum(r.answered for r in per_topic.values())
    correct = sum(r.correct for r in per_topic.values())
    first_total = sum(r.first_total for r in per_topic.values())
    first_correct = sum(r.first_correct for r in per_topic.values())

    # --- sessoes de estudo ------------------------------------------------
    total_seconds, last_7d, series = await _hours(
        session, user, StudySession.subject_id == subject.id, today, days, start_date
    )

    return SubjectOverview(
        period=period,
        studied_seconds_total=total_seconds,
        studied_seconds_last_7d=last_7d,
        answered=answered,
        correct=correct,
        incorrect=answered - correct,
        accuracy=_ratio(correct, answered),
        first_try=FirstTry(
            total=first_total, correct=first_correct, rate=_ratio(first_correct, first_total)
        ),
        topics=topics,
        series=series,
    )


async def build_global_overview(
    session: AsyncSession, user: User, period: Period, now: datetime
) -> GlobalOverview:
    """Indicadores de todas as materias matriculadas (ADR 0007). Tentativas, acertos e horas
    por materia sao do periodo; horas totais e dos 7 dias ignoram o filtro."""
    _, today, days, start_date, window_start = _window(user, period, now)
    enrolled = (
        await session.execute(
            select(Subject.id, Subject.name)
            .join(Enrollment, Enrollment.subject_id == Subject.id)
            .where(Enrollment.user_id == user.id)
            .order_by(Subject.name)
        )
    ).all()
    ids = [sid for sid, _ in enrolled]

    nth = (
        func.row_number()
        .over(partition_by=Attempt.question_id, order_by=(Attempt.created_at, Attempt.id))
        .label("nth")
    )
    ranked = (
        select(
            Topic.subject_id.label("subject_id"),
            Attempt.is_correct.label("is_correct"),
            Attempt.created_at.label("created_at"),
            nth,
        )
        .join(Question, Question.topic_id == Topic.id)
        .join(Attempt, Attempt.question_id == Question.id)
        .where(Topic.subject_id.in_(ids), Attempt.user_id == user.id)
        .subquery()
    )
    stats_q = select(
        ranked.c.subject_id,
        func.count().label("answered"),
        func.count().filter(ranked.c.is_correct).label("correct"),
        func.count().filter(ranked.c.nth == 1).label("first_total"),
        func.count().filter(ranked.c.nth == 1, ranked.c.is_correct).label("first_correct"),
    ).group_by(ranked.c.subject_id)
    if window_start is not None:
        stats_q = stats_q.where(ranked.c.created_at >= window_start)
    per_subject = {row.subject_id: row for row in (await session.execute(stats_q)).all()}

    local_day = cast(func.timezone(literal(user.timezone, String), StudySession.started_at), Date)
    period_seconds_q = (
        select(StudySession.subject_id, func.sum(StudySession.studied_seconds))
        .where(StudySession.user_id == user.id, StudySession.subject_id.in_(ids))
        .group_by(StudySession.subject_id)
    )
    if start_date is not None:
        period_seconds_q = period_seconds_q.where(local_day >= start_date)
    period_seconds = dict((await session.execute(period_seconds_q)).all())

    lines = []
    for sid, name in enrolled:
        row = per_subject.get(sid)
        answered, correct = (row.answered, row.correct) if row else (0, 0)
        lines.append(
            SubjectLine(
                subject_id=sid,
                name=name,
                studied_seconds=int(period_seconds.get(sid, 0)),
                answered=answered,
                correct=correct,
                accuracy=_ratio(correct, answered),
            )
        )
    answered = sum(r.answered for r in per_subject.values())
    correct = sum(r.correct for r in per_subject.values())
    first_total = sum(r.first_total for r in per_subject.values())
    first_correct = sum(r.first_correct for r in per_subject.values())

    total_seconds, last_7d, series = await _hours(
        session, user, StudySession.subject_id.in_(ids), today, days, start_date
    )
    return GlobalOverview(
        period=period,
        studied_seconds_total=total_seconds,
        studied_seconds_last_7d=last_7d,
        answered=answered,
        correct=correct,
        incorrect=answered - correct,
        accuracy=_ratio(correct, answered),
        first_try=FirstTry(
            total=first_total, correct=first_correct, rate=_ratio(first_correct, first_total)
        ),
        series=series,
        subjects=lines,
        goal=await _goal_compliance(session, user, today, days, start_date),
    )


async def _goal_compliance(
    session: AsyncSession, user: User, today: date, days: int | None, start_date: date | None
) -> GoalCompliance:
    """Dias do periodo em que o estudo atingiu a meta diaria (de activity_days). Sem nenhum
    registro no periodo, `rate` e nulo: nao ha dado, nao ha 0% inventado."""
    goal_minutes = (await get_settings(session, user)).daily_goal_minutes
    in_window = ActivityDay.user_id == user.id
    if start_date is not None:
        in_window = and_(in_window, ActivityDay.local_date >= start_date)
    records, met, first_day = (
        await session.execute(
            select(
                func.count(),
                func.count().filter(ActivityDay.studied_seconds >= goal_minutes * 60),
                func.min(ActivityDay.local_date),
            ).where(in_window)
        )
    ).one()
    days_in_period = days if days else ((today - first_day).days + 1 if first_day else 0)
    return GoalCompliance(
        goal_minutes=goal_minutes,
        days_in_period=days_in_period,
        days_met=met,
        rate=met / days_in_period if records and days_in_period else None,
    )


def _next_month(d: date) -> date:
    return date(d.year + (d.month == 12), d.month % 12 + 1, 1)


async def scoped_questions(
    session: AsyncSession,
    user: User,
    subject: Subject,
    scope: Scope,
    topic_id: UUID | None,
    limit: int,
    offset: int = 0,
) -> list[ScopedQuestion]:
    """Questoes da materia para praticar, sem gabarito. Ordem estavel por id; pagina por offset."""
    attempted = exists().where(Attempt.user_id == user.id, Attempt.question_id == Question.id)
    saved = exists().where(
        SavedQuestion.user_id == user.id, SavedQuestion.question_id == Question.id
    )
    query = (
        select(Question, Topic.name, saved.label("saved"))
        .join(Topic, Question.topic_id == Topic.id)
        .where(Topic.subject_id == subject.id)
        .order_by(Question.id)
        .limit(limit)
        .offset(offset)
    )
    if topic_id is not None:
        # Assunto de outra materia (ou inexistente) = 404, nao lista vazia.
        owns = await session.scalar(
            select(Topic.id).where(Topic.id == topic_id, Topic.subject_id == subject.id)
        )
        if owns is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Assunto nao encontrado")
        query = query.where(Question.topic_id == topic_id)
    if scope == "new":
        query = query.where(~attempted)
    elif scope == "saved":
        query = query.where(saved)
    elif scope == "wrong":
        latest = (
            select(
                Attempt.question_id.label("question_id"),
                Attempt.is_correct.label("is_correct"),
                func.row_number()
                .over(
                    partition_by=Attempt.question_id,
                    order_by=(Attempt.created_at.desc(), Attempt.id.desc()),
                )
                .label("rn"),
            )
            .where(Attempt.user_id == user.id)
            .subquery()
        )
        wrong_ids = select(latest.c.question_id).where(latest.c.rn == 1, ~latest.c.is_correct)
        query = query.where(Question.id.in_(wrong_ids))
    rows = (await session.execute(query)).all()
    return [
        ScopedQuestion(
            id=q.id,
            topic_id=q.topic_id,
            topic_name=topic_name,
            statement=q.statement,
            choices=q.choices,
            source=q.source,
            license=q.license,
            saved=is_saved,
        )
        for q, topic_name, is_saved in rows
    ]


_STATEMENT_PREVIEW = 140


async def attempt_history(
    session: AsyncSession, user: User, subject: Subject, limit: int, offset: int
) -> list[AttemptItem]:
    rows = (
        await session.execute(
            select(Attempt, Question.statement, Topic.name)
            .join(Question, Attempt.question_id == Question.id)
            .join(Topic, Question.topic_id == Topic.id)
            .where(Attempt.user_id == user.id, Topic.subject_id == subject.id)
            .order_by(Attempt.created_at.desc(), Attempt.id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()
    return [
        AttemptItem(
            id=a.id,
            question_id=a.question_id,
            topic_name=topic_name,
            statement=statement
            if len(statement) <= _STATEMENT_PREVIEW
            else statement[:_STATEMENT_PREVIEW] + "…",
            answer=a.answer,
            is_correct=a.is_correct,
            created_at=a.created_at,
        )
        for a, statement, topic_name in rows
    ]
