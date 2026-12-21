"""Regras de idade. Usuario sem data de nascimento e tratado como menor (privacidade por padrao)."""

from datetime import date

ADULT_AGE = 18


def is_restricted_minor(birth_date: date | None, today: date | None = None) -> bool:
    if birth_date is None:
        return True
    today = today or date.today()
    age = (
        today.year
        - birth_date.year
        - ((today.month, today.day) < (birth_date.month, birth_date.day))
    )
    return age < ADULT_AGE
