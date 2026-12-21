from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import func, select

from estudos.core.db import SessionLocal
from estudos.modules.study.models import StudySession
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


async def _count() -> int:
    async with SessionLocal() as s:
        return await s.scalar(select(func.count()).select_from(StudySession))


async def test_creates_session(client, ana, catalog):
    r = await _post(client, ana, _body(catalog["subject_id"]))
    assert r.status_code == 201, r.text
    assert r.json()["studied_seconds"] == 1500
    assert r.json()["subject_id"] == catalog["subject_id"]


async def test_replay_returns_same_session_without_duplicating(client, ana, catalog):
    body = _body(catalog["subject_id"])
    first = await _post(client, ana, body)
    again = await _post(client, ana, {**body, "studied_seconds": 60})  # corpo diferente
    assert (first.status_code, again.status_code) == (201, 200)
    assert again.json()["id"] == first.json()["id"]
    assert again.json()["studied_seconds"] == 1500
    assert await _count() == 1


async def test_same_client_id_for_two_users_is_allowed(client, ana, bia, catalog):
    body = _body(catalog["subject_id"])
    assert (await _post(client, ana, body)).status_code == 201
    assert (await _post(client, bia, body)).status_code == 201
    assert await _count() == 2


async def test_rejects_naive_datetimes(client, ana, catalog):
    naive = datetime.now(UTC).replace(tzinfo=None)
    r = await _post(
        client,
        ana,
        _body(
            catalog["subject_id"],
            started_at=(naive - timedelta(minutes=5)).isoformat(),
            ended_at=naive.isoformat(),
            studied_seconds=60,
        ),
    )
    assert r.status_code == 422


async def test_rejects_duration_longer_than_interval(client, ana, catalog):
    r = await _post(client, ana, _body(catalog["subject_id"], studied_seconds=1900))
    assert r.status_code == 422


async def test_rejects_future_end(client, ana, catalog):
    ended = datetime.now(UTC) + timedelta(minutes=10)
    r = await _post(
        client,
        ana,
        _body(
            catalog["subject_id"],
            started_at=(ended - timedelta(minutes=5)).isoformat(),
            ended_at=ended.isoformat(),
            studied_seconds=300,
        ),
    )
    assert r.status_code == 422


async def test_rejects_too_old(client, ana, catalog):
    ended = datetime.now(UTC) - timedelta(days=8)
    r = await _post(
        client,
        ana,
        _body(
            catalog["subject_id"],
            started_at=(ended - timedelta(minutes=5)).isoformat(),
            ended_at=ended.isoformat(),
            studied_seconds=300,
        ),
    )
    assert r.status_code == 422


async def test_rejects_end_before_start(client, ana, catalog):
    now = datetime.now(UTC) - timedelta(minutes=1)
    r = await _post(
        client,
        ana,
        _body(
            catalog["subject_id"],
            started_at=now.isoformat(),
            ended_at=(now - timedelta(minutes=5)).isoformat(),
            studied_seconds=60,
        ),
    )
    assert r.status_code == 422


@pytest.mark.parametrize("seconds", [0, -5, 43201])
async def test_rejects_zero_negative_and_over_12h(client, ana, catalog, seconds):
    ended = datetime.now(UTC) - timedelta(seconds=5)
    r = await _post(
        client,
        ana,
        _body(
            catalog["subject_id"],
            started_at=(ended - timedelta(hours=20)).isoformat(),
            ended_at=ended.isoformat(),
            studied_seconds=seconds,
        ),
    )
    assert r.status_code == 422


async def test_other_users_subject_is_404(client, ana, bia):
    own = (await client.post("/subjects", json={"name": "So da Bia"}, headers=auth(bia))).json()
    assert (await _post(client, ana, _body(own["id"]))).status_code == 404
