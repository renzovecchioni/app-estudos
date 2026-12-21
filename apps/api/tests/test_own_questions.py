import pytest
from sqlalchemy import func, select

from estudos.core.db import SessionLocal
from estudos.modules.questions.models import SavedQuestion
from tests.conftest import auth

VALID = {
    "statement": "Quanto e 2 + 2?",
    "choices": ["3", "4", "5"],
    "correct_answer": "4",
    "short_solution": "Soma simples.",
}


async def _own_topic(client, tokens) -> str:
    subject = (
        await client.post("/subjects", json={"name": "Minha materia"}, headers=auth(tokens))
    ).json()
    r = await client.post(
        f"/subjects/{subject['id']}/topics", json={"name": "Soma"}, headers=auth(tokens)
    )
    assert r.status_code == 201
    return r.json()["id"]


async def _create(client, tokens, topic_id, **over):
    return await client.post(
        "/questions", json={"topic_id": topic_id, **VALID, **over}, headers=auth(tokens)
    )


async def test_create_own_question_and_practice_it(client, ana):
    topic_id = await _own_topic(client, ana)
    r = await _create(client, ana, topic_id, step_solution="2 mais 2.")
    assert r.status_code == 201, r.text
    q = r.json()
    assert "correct_answer" not in q and q["source"] == "Autoral (usuário)"
    listed = await client.get("/questions", params={"topic_id": topic_id}, headers=auth(ana))
    assert [x["id"] for x in listed.json()] == [q["id"]]
    attempt = await client.post(
        "/attempts", json={"question_id": q["id"], "answer": "4"}, headers=auth(ana)
    )
    assert attempt.status_code == 201 and attempt.json()["is_correct"] is True
    sol = await client.get(f"/questions/{q['id']}/solution", headers=auth(ana))
    assert sol.status_code == 200 and sol.json()["step_solution"] == "2 mais 2."


async def test_cannot_add_question_to_catalog_topic(client, ana, catalog):
    r = await _create(client, ana, catalog["topic_id"])
    assert r.status_code == 403


async def test_other_users_topic_is_404(client, ana, bia):
    topic_id = await _own_topic(client, bia)
    assert (await _create(client, ana, topic_id)).status_code == 404


async def test_unknown_topic_is_404(client, ana):
    assert (await _create(client, ana, "00000000-0000-0000-0000-000000000000")).status_code == 404


async def test_other_user_cannot_see_or_attempt_own_question(client, ana, bia):
    topic_id = await _own_topic(client, ana)
    qid = (await _create(client, ana, topic_id)).json()["id"]
    assert (await client.get(f"/questions/{qid}", headers=auth(bia))).status_code == 404
    r = await client.post("/attempts", json={"question_id": qid, "answer": "4"}, headers=auth(bia))
    assert r.status_code == 404


@pytest.mark.parametrize(
    "over",
    [
        {"choices": ["so uma"], "correct_answer": "so uma"},
        {"choices": [str(i) for i in range(9)], "correct_answer": "1"},
        {"choices": ["4", " 4 ", "5"]},
        {"choices": ["4", "  ", "5"]},
        {"correct_answer": "9"},
        {"statement": "   "},
    ],
)
async def test_invalid_question_payloads(client, ana, over):
    topic_id = await _own_topic(client, ana)
    assert (await _create(client, ana, topic_id, **over)).status_code == 422


async def _saved_count() -> int:
    async with SessionLocal() as s:
        return await s.scalar(select(func.count()).select_from(SavedQuestion))


async def test_save_is_idempotent_and_per_user(client, ana, bia, catalog):
    qid = catalog["question_ids"][0]
    for _ in range(2):
        assert (await client.put(f"/questions/{qid}/saved", headers=auth(ana))).status_code == 204
    assert await _saved_count() == 1
    assert (await client.put(f"/questions/{qid}/saved", headers=auth(bia))).status_code == 204
    assert await _saved_count() == 2
    for _ in range(2):
        assert (
            await client.delete(f"/questions/{qid}/saved", headers=auth(ana))
        ).status_code == 204
    assert await _saved_count() == 1  # o salvo da Bia continua


async def test_save_invisible_question_is_404(client, ana, bia):
    topic_id = await _own_topic(client, ana)
    qid = (await _create(client, ana, topic_id)).json()["id"]
    assert (await client.put(f"/questions/{qid}/saved", headers=auth(bia))).status_code == 404
    assert (await client.delete(f"/questions/{qid}/saved", headers=auth(bia))).status_code == 404
