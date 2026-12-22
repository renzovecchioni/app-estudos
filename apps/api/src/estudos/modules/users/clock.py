from datetime import UTC, date, datetime
from zoneinfo import ZoneInfo

from estudos.modules.users.models import User


def _now() -> datetime:
    """Unico ponto que le o relogio; os testes o substituem."""
    return datetime.now(UTC)


def local_today(user: User, now: datetime | None = None) -> date:
    """Data de hoje no fuso do usuario (`now` precisa ter fuso)."""
    return (now or _now()).astimezone(ZoneInfo(user.timezone)).date()
