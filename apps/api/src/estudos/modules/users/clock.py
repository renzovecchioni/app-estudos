from datetime import UTC, date, datetime
from zoneinfo import ZoneInfo

from estudos.modules.users.models import User


def utcnow() -> datetime:
    """Unico ponto que le o relogio; os testes o substituem."""
    return datetime.now(UTC)


def local_date(user: User, moment: datetime) -> date:
    """Dia civil de `moment` (com fuso) no fuso atual do usuario."""
    return moment.astimezone(ZoneInfo(user.timezone)).date()


def local_today(user: User, now: datetime | None = None) -> date:
    """Data de hoje no fuso do usuario (`now` precisa ter fuso)."""
    return local_date(user, now or utcnow())
