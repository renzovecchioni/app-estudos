"""Regras puras da sequencia de dias (ADR 0007). Sem banco: recebe datas locais ja prontas."""

from datetime import date, timedelta

QUALIFY_SECONDS = 300  # 5 minutos de estudo concluido...
QUALIFY_QUESTIONS = 5  # ...ou 5 questoes respondidas no dia local


def is_active_day(studied_seconds: int, questions_answered: int) -> bool:
    """Abrir o app nao conta: so estudo ou questoes."""
    return studied_seconds >= QUALIFY_SECONDS or questions_answered >= QUALIFY_QUESTIONS


def compute_streaks(active: set[date], today: date) -> tuple[int, int]:
    """(atual, maior). A atual continua viva ate o fim de hoje se ontem esta ativo."""
    past = {d for d in active if d <= today}
    cursor = today if today in past else today - timedelta(days=1)
    current = 0
    while cursor in past:
        current += 1
        cursor -= timedelta(days=1)

    longest = run = 0
    previous: date | None = None
    for day in sorted(active):
        run = run + 1 if previous is not None and day - previous == timedelta(days=1) else 1
        longest = max(longest, run)
        previous = day
    return current, longest
