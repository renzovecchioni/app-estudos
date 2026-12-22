from datetime import date

from pydantic import BaseModel


class DayOut(BaseModel):
    date: date
    studied_seconds: int
    questions_answered: int
    active: bool  # cumpriu a regra de dia ativo (streaks.is_active_day)
    goal_met: bool  # estudou ao menos a meta diaria de minutos


class StreakOut(BaseModel):
    current: int
    longest: int
    active_days_total: int
    today: DayOut
    goal_minutes: int
    # A regra de dia ativo, para a tela explica-la sem copiar os numeros.
    min_seconds: int
    min_questions: int
