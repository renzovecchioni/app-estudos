from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from tests.conftest import auth


async def _enroll(client, tokens, subject_id):
    r = await client.put(
        f"/enrollments/{subject_id}", json={"daily_minutes": 20}, headers=auth(tokens)
    )
    assert r.status_code == 200, r.text


async def _answer(client, tokens, question_id, answer):
    r = await client.post(
        "/attempts", json={"question_id": question_id, "answer": answer}, headers=auth(tokens)
    )
    assert r.status_code == 201, r.text


async def _study(client, tokens, subject_id, seconds):
    ended = datetime.now(UTC) - timedelta(seconds=5)
    r = await client.post(
        "/study-sessions",
        json={
            "client_id": str(uuid4()),
            "subject_id": subject_id,
            "started_at": (ended - timedelta(seconds=seconds + 10)).isoformat(),
            "ended_at": ended.isoformat(),
            "studied_seconds": seconds,
        },
        headers=auth(tokens),
    )
    assert r.status_code == 201, r.text


async def _cards(client, tokens):
    r = await client.get("/learn/subjects", headers=auth(tokens))
    assert r.status_code == 200, r.text
    return r.json()


async def test_only_enrolled_subjects(client, ana, catalog):
    assert await _cards(client, ana) == []
    await _enroll(client, ana, catalog["subject_id"])
    cards = await _cards(client, ana)
    assert [c["subject_id"] for c in cards] == [catalog["subject_id"]]


async def test_new_user_card_has_null_accuracy_and_zero_progress(client, ana, catalog):
    await _enroll(client, ana, catalog["subject_id"])
    card = (await _cards(client, ana))[0]
    assert card["name"] == "Probabilidade" and card["is_catalog"] is True
    assert card["answered"] == 0 and card["correct"] == 0
    assert card["accuracy"] is None
    assert card["progress"] == 0.0
    assert card["topic_count"] == 2
    assert card["studied_seconds"] == 0
    assert card["daily_minutes"] == 20 and card["exam_date"] is None


async def test_custom_subject_without_questions_has_null_progress(client, ana):
    own = (await client.post("/subjects", json={"name": "Minha"}, headers=auth(ana))).json()
    await _enroll(client, ana, own["id"])
    card = (await _cards(client, ana))[0]
    assert card["is_catalog"] is False
    assert card["progress"] is None and card["accuracy"] is None and card["topic_count"] == 0


async def test_counts_and_accuracy_after_attempts(client, ana, catalog):
    await _enroll(client, ana, catalog["subject_id"])
    q = catalog["question_ids"]
    await _answer(client, ana, q[0], "B")  # certa
    await _answer(client, ana, q[1], "A")  # errada
    card = (await _cards(client, ana))[0]
    assert (card["answered"], card["correct"]) == (2, 1)
    assert card["accuracy"] == pytest.approx(0.5)
    assert card["progress"] == pytest.approx(1 / 3)


async def test_progress_counts_distinct_questions(client, ana, catalog):
    await _enroll(client, ana, catalog["subject_id"])
    q = catalog["question_ids"]
    await _answer(client, ana, q[0], "B")
    await _answer(client, ana, q[0], "B")
    card = (await _cards(client, ana))[0]
    assert card["answered"] == 2
    assert card["progress"] == pytest.approx(1 / 3)


async def test_studied_seconds_sums_sessions(client, ana, catalog):
    await _enroll(client, ana, catalog["subject_id"])
    await _study(client, ana, catalog["subject_id"], 600)
    await _study(client, ana, catalog["subject_id"], 900)
    assert (await _cards(client, ana))[0]["studied_seconds"] == 1500


async def test_cards_ignore_other_users_data(client, ana, bia, catalog):
    await _enroll(client, ana, catalog["subject_id"])
    await _enroll(client, bia, catalog["subject_id"])
    await _answer(client, bia, catalog["question_ids"][0], "B")
    await _study(client, bia, catalog["subject_id"], 600)
    card = (await _cards(client, ana))[0]
    assert (card["answered"], card["studied_seconds"], card["progress"]) == (0, 0, 0.0)
