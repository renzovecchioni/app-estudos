from datetime import date

from estudos.modules.users.policy import is_restricted_minor

HOJE = date(2026, 12, 21)


def test_without_birth_date_is_restricted():
    assert is_restricted_minor(None, today=HOJE) is True


def test_turning_18_today_is_not_restricted():
    assert is_restricted_minor(date(2008, 12, 21), today=HOJE) is False


def test_one_day_before_18_is_restricted():
    assert is_restricted_minor(date(2008, 12, 22), today=HOJE) is True


def test_adult_is_not_restricted():
    assert is_restricted_minor(date(1990, 1, 1), today=HOJE) is False


def test_leap_day_birth():
    born = date(2008, 2, 29)
    assert is_restricted_minor(born, today=date(2026, 2, 28)) is True
    assert is_restricted_minor(born, today=date(2026, 3, 1)) is False
