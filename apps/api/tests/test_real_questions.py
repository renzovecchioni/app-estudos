"""Volta completa pela API usando as questoes reais do arquivo Renzotheus_ENEM_*.txt.

As solucoes ainda nao existem para essas questoes: aqui usamos uma solucao provisoria so no
banco de teste. O teste e ignorado se o arquivo nao estiver no repositorio.
"""

import sys
from dataclasses import replace
from pathlib import Path

import pytest

from estudos.core.db import SessionLocal
from estudos.modules.questions.importer import parse_pair
from tests.conftest import auth

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from import_questions import save  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parents[3]
QUESTIONS_FILE = next(REPO_ROOT.glob("Renzotheus_ENEM_*_questoes_com_gabarito.txt"), None)

pytestmark = pytest.mark.skipif(QUESTIONS_FILE is None, reason="arquivo de questoes ausente")


@pytest.fixture
async def real_catalog():
    result = parse_pair(QUESTIONS_FILE.read_text(encoding="utf-8"), None)
    assert result.errors == []
    result.questions = [
        replace(q, short_solution="(solucao provisoria de teste)") for q in result.questions
    ]
    async with SessionLocal() as s:
        created = await save(s, result)
    assert created == len(result.questions)
    return result


async def topics_by_name(client, who):
    topics = {}
    for subject in (await client.get("/subjects", headers=auth(who))).json():
        rows = await client.get(f"/subjects/{subject['id']}/topics", headers=auth(who))
        for t in rows.json():
            topics[(subject["name"], t["name"])] = t["id"]
    return topics


async def test_every_real_question_is_served_and_answerable(client, ana, real_catalog):
    expected = {(q.subject, q.topic) for q in real_catalog.questions}
    topics = await topics_by_name(client, ana)
    assert set(topics) == expected

    by_statement = {q.statement: q for q in real_catalog.questions}
    served = 0
    for topic_id in topics.values():
        r = await client.get(f"/questions?topic_id={topic_id}", headers=auth(ana))
        assert r.status_code == 200
        assert "correct_answer" not in r.text and "short_solution" not in r.text
        for item in r.json():
            parsed = by_statement[item["statement"]]
            assert item["choices"] == parsed.choices
            res = await client.post(
                "/attempts",
                json={"question_id": item["id"], "answer": parsed.correct_answer},
                headers=auth(ana),
            )
            assert res.status_code == 201, res.text
            assert res.json()["is_correct"] is True, parsed.number
            served += 1
    assert served == len(real_catalog.questions)


async def test_error_cycle_with_real_questions(client, ana, real_catalog):
    topics = await topics_by_name(client, ana)
    subjects = (await client.get("/subjects", headers=auth(ana))).json()
    subject_id = next(s["id"] for s in subjects if s["name"] == "Probabilidade")
    await client.put(
        f"/enrollments/{subject_id}",
        json={"exam_date": "2026-12-25", "daily_minutes": 20},
        headers=auth(ana),
    )

    topic_id = topics[("Probabilidade", "Probabilidade condicional")]
    question = (await client.get(f"/questions?topic_id={topic_id}", headers=auth(ana))).json()[0]
    parsed = next(q for q in real_catalog.questions if q.statement == question["statement"])
    wrong = next(c for c in parsed.choices if c != parsed.correct_answer)

    res = await client.post(
        "/attempts", json={"question_id": question["id"], "answer": wrong}, headers=auth(ana)
    )
    assert res.json()["is_correct"] is False and res.json()["mistake_id"]

    mistakes = (await client.get("/mistakes", headers=auth(ana))).json()
    assert [m["topic_name"] for m in mistakes] == ["Probabilidade condicional"]

    today = (await client.get("/today", headers=auth(ana))).json()
    assert len(today["correction"]) == 1
    assert question["id"] not in [i["question_id"] for i in today["new"]]
    assert len(today["new"]) >= 1
