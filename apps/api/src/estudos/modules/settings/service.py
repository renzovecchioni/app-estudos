from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.modules.settings.models import UserSettings
from estudos.modules.settings.schemas import SettingsOut, SettingsPatch
from estudos.modules.users.models import User

DEFAULTS = SettingsOut(
    daily_goal_minutes=20,
    streak_enabled=False,
    reminders_enabled=False,
    reminder_time="19:00",
)


def _out(row: UserSettings) -> SettingsOut:
    return SettingsOut(
        daily_goal_minutes=row.daily_goal_minutes,
        streak_enabled=row.streak_enabled,
        reminders_enabled=row.reminders_enabled,
        reminder_time=row.reminder_time,
    )


async def get_settings(session: AsyncSession, user: User) -> SettingsOut:
    """Sem linha, devolve os padroes sem criar nada."""
    row = await session.get(UserSettings, user.id)
    return _out(row) if row else DEFAULTS


async def update_settings(session: AsyncSession, user: User, patch: SettingsPatch) -> SettingsOut:
    """Upsert so com os campos enviados; os demais mantem o valor (ou o padrao do banco)."""
    changes = patch.model_dump(exclude_unset=True)
    stmt = insert(UserSettings).values(user_id=user.id, **changes)
    if changes:
        stmt = stmt.on_conflict_do_update(index_elements=["user_id"], set_=changes)
    else:
        stmt = stmt.on_conflict_do_nothing(index_elements=["user_id"])
    await session.execute(stmt)
    await session.commit()
    return await get_settings(session, user)
