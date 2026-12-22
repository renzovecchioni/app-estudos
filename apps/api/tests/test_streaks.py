from datetime import date, timedelta

import pytest

from estudos.modules.activity.streaks import (
    QUALIFY_QUESTIONS,
    QUALIFY_SECONDS,
    compute_streaks,
    is_active_day,
)

TODAY = date(2026, 12, 21)


def days(*offsets: int) -> set[date]:
    return {TODAY - timedelta(days=o) for o in offsets}


@pytest.mark.parametrize(
    "active,expected",
    [
        (set(), (0, 0)),
        (days(0), (1, 1)),
        (days(0, 1, 2), (3, 3)),
        (days(1, 2), (2, 2)),  # sem hoje, mas ontem esta ativo: sequencia viva
        (days(2), (0, 1)),  # so anteontem: sequencia quebrada
        (days(0, 1, 3), (2, 2)),  # buraco de 1 dia
        (days(0, 1, 5, 6, 7, 8), (2, 4)),  # bloco antigo maior que o atual
        (days(3, 4, 5, 6), (0, 4)),
    ],
)
def test_compute_streaks(active, expected):
    assert compute_streaks(active, TODAY) == expected


def test_old_block_longer_than_current():
    current, longest = compute_streaks(days(0, 10, 11, 12, 13, 14), TODAY)
    assert (current, longest) == (1, 5)
    assert longest > current


def test_crosses_month_and_year_boundary():
    active = {date(2026, 12, 30), date(2026, 12, 31), date(2027, 1, 1), date(2027, 1, 2)}
    assert compute_streaks(active, date(2027, 1, 2)) == (4, 4)
    # fevereiro de ano bissexto
    leap = {date(2028, 2, 28), date(2028, 2, 29), date(2028, 3, 1)}
    assert compute_streaks(leap, date(2028, 3, 1)) == (3, 3)


def test_future_dates_do_not_extend_the_current_streak():
    # relogio do aparelho adiantado grava um dia "futuro": nao conta como sequencia atual
    active = days(0, 1) | {TODAY + timedelta(days=1)}
    assert compute_streaks(active, TODAY)[0] == 2


@pytest.mark.parametrize(
    "seconds,questions,expected",
    [(299, 4, False), (300, 0, True), (0, 5, True), (0, 0, False), (299, 5, True), (300, 4, True)],
)
def test_is_active_day(seconds, questions, expected):
    assert is_active_day(seconds, questions) is expected


def test_thresholds_are_the_documented_ones():
    assert (QUALIFY_SECONDS, QUALIFY_QUESTIONS) == (300, 5)
