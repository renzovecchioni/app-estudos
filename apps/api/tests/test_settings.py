import pytest
from sqlalchemy import func, select

from estudos.core.db import SessionLocal
from estudos.modules.settings.models import UserSettings
from tests.conftest import auth

DEFAULTS = {
    "daily_goal_minutes": 20,
    "streak_enabled": False,
    "reminders_enabled": False,
    "reminder_time": "19:00",
}


async def _rows() -> int:
    async with SessionLocal() as s:
        return await s.scalar(select(func.count()).select_from(UserSettings))


async def test_defaults_for_new_user_without_creating_row(client, ana):
    r = await client.get("/settings", headers=auth(ana))
    assert r.status_code == 200
    assert r.json() == DEFAULTS
    assert await _rows() == 0


async def test_patch_partial_keeps_other_fields(client, ana):
    r = await client.patch("/settings", json={"daily_goal_minutes": 45}, headers=auth(ana))
    assert r.status_code == 200
    assert r.json() == {**DEFAULTS, "daily_goal_minutes": 45}
    r = await client.patch("/settings", json={"streak_enabled": True}, headers=auth(ana))
    assert r.json() == {**DEFAULTS, "daily_goal_minutes": 45, "streak_enabled": True}
    assert (await client.get("/settings", headers=auth(ana))).json() == r.json()


async def test_patch_twice_updates_same_row(client, ana):
    await client.patch("/settings", json={"reminder_time": "07:30"}, headers=auth(ana))
    await client.patch("/settings", json={"reminder_time": "21:05"}, headers=auth(ana))
    assert await _rows() == 1
    r = await client.get("/settings", headers=auth(ana))
    assert r.json()["reminder_time"] == "21:05"


async def test_empty_patch_is_ok_and_changes_nothing(client, ana):
    r = await client.patch("/settings", json={}, headers=auth(ana))
    assert r.status_code == 200
    assert r.json() == DEFAULTS


@pytest.mark.parametrize(
    "body",
    [
        {"daily_goal_minutes": 4},
        {"daily_goal_minutes": 601},
        {"reminder_time": "7:00"},
        {"reminder_time": "24:00"},
        {"reminder_time": "19:60"},
        {"daily_goal_minutes": None},
        {"streak_enabled": None},
        {"reminders_enabled": None},
        {"reminder_time": None},
    ],
)
async def test_invalid_values_are_rejected(client, ana, body):
    r = await client.patch("/settings", json=body, headers=auth(ana))
    assert r.status_code == 422
    assert await _rows() == 0


async def test_isolated_between_users(client, ana, bia):
    await client.patch(
        "/settings", json={"daily_goal_minutes": 90, "streak_enabled": True}, headers=auth(ana)
    )
    r = await client.get("/settings", headers=auth(bia))
    assert r.json() == DEFAULTS


async def test_requires_login(client):
    assert (await client.get("/settings")).status_code == 401
    assert (await client.patch("/settings", json={})).status_code == 401
