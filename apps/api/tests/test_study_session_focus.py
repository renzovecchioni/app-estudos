from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from tests.conftest import auth


def _body(subject_id: str, **over) -> dict:
    ended = datetime.now(UTC) - timedelta(seconds=5)
    started = ended - timedelta(minutes=30)
    body = {
        "client_id": str(uuid4()),
        "subject_id": subject_id,
        "started_at": started.isoformat(),
        "ended_at": ended.isoformat(),
        "studied_seconds": 1500,
    }
    body.update(over)
    return body


async def _post(client, tokens, body):
    return await client.post("/study-sessions", json=body, headers=auth(tokens))


async def test_old_body_still_valid_and_is_free(client, ana, catalog):
    r = await _post(client, ana, _body(catalog["subject_id"]))
    assert r.status_code == 201, r.text
    out = r.json()
    assert (out["method"], out["goal"], out["planned_seconds"], out["interruptions"]) == (
        "free",
        None,
        None,
        0,
    )


async def test_custom_session_persists_everything(client, ana, catalog):
    body = _body(
        catalog["subject_id"],
        method="custom",
        planned_seconds=1500,
        goal="  Terminar o capitulo 3  ",
        interruptions=2,
    )
    r = await _post(client, ana, body)
    assert r.status_code == 201, r.text
    out = r.json()
    assert (out["method"], out["planned_seconds"], out["goal"], out["interruptions"]) == (
        "custom",
        1500,
        "Terminar o capitulo 3",
        2,
    )


async def test_pomodoro_session_without_planned_seconds(client, ana, catalog):
    r = await _post(client, ana, _body(catalog["subject_id"], method="pomodoro"))
    assert r.status_code == 201 and r.json()["method"] == "pomodoro"


@pytest.mark.parametrize(
    "over",
    [
        {"method": "custom"},  # custom exige planned_seconds
        {"method": "pomodoro", "planned_seconds": 1500},
        {"method": "free", "planned_seconds": 1500},
        {"method": "custom", "planned_seconds": 299},
        {"method": "custom", "planned_seconds": 14401},
        {"goal": "x" * 141},
        {"interruptions": -1},
        {"interruptions": 1001},
        {"method": "zen"},
    ],
)
async def test_invalid_focus_fields_are_422(client, ana, catalog, over):
    r = await _post(client, ana, _body(catalog["subject_id"], **over))
    assert r.status_code == 422, r.text


async def test_blank_goal_becomes_null_and_limits_are_inclusive(client, ana, catalog):
    r = await _post(client, ana, _body(catalog["subject_id"], goal="   "))
    assert r.status_code == 201 and r.json()["goal"] is None
    for planned in (300, 14400):
        r = await _post(
            client, ana, _body(catalog["subject_id"], method="custom", planned_seconds=planned)
        )
        assert r.status_code == 201, r.text
    r = await _post(client, ana, _body(catalog["subject_id"], goal="x" * 140, interruptions=1000))
    assert r.status_code == 201


async def test_replay_returns_original_fields(client, ana, catalog):
    first = _body(
        catalog["subject_id"], method="custom", planned_seconds=1500, goal="meta", interruptions=1
    )
    a = await _post(client, ana, first)
    assert a.status_code == 201
    again = {**first, "method": "free", "goal": "outra", "interruptions": 9}
    again.pop("planned_seconds")
    b = await _post(client, ana, again)
    assert b.status_code == 200
    assert b.json() == a.json()
