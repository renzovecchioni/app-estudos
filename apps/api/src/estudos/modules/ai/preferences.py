"""Preferencias de aprendizado: declaradas pelo usuario; o app nao infere estilo."""

from sqlalchemy import delete, func
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.modules.ai.models import AiPreference
from estudos.modules.ai.schemas import PreferencesIn
from estudos.modules.users.models import User


async def get(session: AsyncSession, user: User) -> AiPreference | None:
    return await session.get(AiPreference, user.id)


async def put(session: AsyncSession, user: User, body: PreferencesIn) -> AiPreference:
    """Grava o conjunto inteiro (cria ou substitui) em uma unica instrucao."""
    values = {
        "styles": list(body.styles),
        "education_level": body.education_level,
        "notes": body.notes,
    }
    return await session.scalar(
        pg_insert(AiPreference)
        .values(user_id=user.id, **values)
        .on_conflict_do_update(
            index_elements=[AiPreference.user_id], set_={**values, "updated_at": func.now()}
        )
        .returning(AiPreference)
        .execution_options(populate_existing=True)
    )


async def reset(session: AsyncSession, user: User) -> None:
    await session.execute(delete(AiPreference).where(AiPreference.user_id == user.id))
