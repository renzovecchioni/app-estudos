from pydantic import BaseModel, ConfigDict, Field, field_validator

REMINDER_PATTERN = r"^([01][0-9]|2[0-3]):[0-5][0-9]$"


class SettingsOut(BaseModel):
    daily_goal_minutes: int
    streak_enabled: bool
    reminders_enabled: bool
    reminder_time: str


class SettingsPatch(BaseModel):
    """Campo ausente nao muda; `null` e recusado (nenhum campo aceita valor vazio)."""

    model_config = ConfigDict(extra="forbid")

    daily_goal_minutes: int | None = Field(default=None, ge=5, le=600)
    streak_enabled: bool | None = None
    reminders_enabled: bool | None = None
    reminder_time: str | None = Field(default=None, pattern=REMINDER_PATTERN)

    @field_validator("*", mode="before")
    @classmethod
    def _no_explicit_null(cls, value):
        # So roda para campos enviados; os ausentes ficam com o padrao None e nao mudam.
        if value is None:
            raise ValueError("este campo nao aceita valor vazio")
        return value
