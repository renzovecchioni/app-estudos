import asyncio
from datetime import UTC, datetime, timedelta

from tests.conftest import auth


async def attempt(client, who, qid, answer, hint=False):
    r = await client.post(
        "/attempts",
        json={"question_id": qid, "answer": answer, "hint_used": hint},
        headers=auth(who),
    )
    assert r.status_code == 201, r.text
    return r.json()


async def test_subjects_and_enrollment(client, ana, catalog):
    subjects = (await client.get("/subjects", headers=auth(ana))).json()
    assert [s["name"] for s in subjects] == ["Probabilidade"]

    r = await client.put(
        f"/enrollments/{catalog['subject_id']}",
        json={"exam_date": "2026-12-25", "daily_minutes": 20},
        headers=auth(ana),
    )
    assert r.status_code == 200 and r.json()["daily_minutes"] == 20

    own = await client.post("/subjects", json={"name": "Calculo"}, headers=auth(ana))
    assert own.status_code == 201


async def test_cannot_add_topic_to_catalog_or_other_users_subject(client, ana, bia, catalog):
    r = await client.post(
        f"/subjects/{catalog['subject_id']}/topics", json={"name": "x"}, headers=auth(ana)
    )
    assert r.status_code == 403
    mine = (await client.post("/subjects", json={"name": "Calculo"}, headers=auth(ana))).json()
    r = await client.get(f"/subjects/{mine['id']}/topics", headers=auth(bia))
    assert r.status_code == 404


async def test_question_listing_does_not_leak_answers(client, ana, catalog):
    r = await client.get(f"/questions?topic_id={catalog['topic_id']}", headers=auth(ana))
    assert r.status_code == 200 and len(r.json()) == 3
    body = r.text
    assert "correct_answer" not in body and "short_solution" not in body
    assert "step_solution" not in body


async def test_wrong_attempt_creates_mistake_and_review_for_tomorrow(client, ana, catalog):
    q = catalog["question_ids"][0]
    res = await attempt(client, ana, q, "A")
    assert res["is_correct"] is False
    assert res["short_solution"] == "Resposta curta"
    assert res["mistake_id"]

    due = datetime.fromisoformat(res["next_review_at"])
    assert timedelta(hours=23) < due - datetime.now(UTC) < timedelta(hours=25)

    mistakes = (await client.get("/mistakes", headers=auth(ana))).json()
    assert len(mistakes) == 1
    assert mistakes[0]["topic_name"] == "Probabilidade condicional"
    assert mistakes[0]["confirmed_at"] is None

    c = await client.post(
        f"/mistakes/{mistakes[0]['id']}/confirm",
        json={"note": "Confundi a condicao"},
        headers=auth(ana),
    )
    assert c.status_code == 200 and c.json()["confirmed_at"] and c.json()["note"]
    only_open = (await client.get("/mistakes?only_unconfirmed=true", headers=auth(ana))).json()
    assert only_open == []


async def test_correct_without_hint_advances_stage_hint_resets(client, ana, catalog):
    q = catalog["question_ids"]
    first = await attempt(client, ana, q[0], "B")
    assert first["is_correct"] and first["mistake_id"] is None and first["review_stage"] == 0
    second = await attempt(client, ana, q[1], "B")
    assert second["review_stage"] == 1
    hinted = await attempt(client, ana, q[2], "B", hint=True)
    assert hinted["is_correct"] and hinted["review_stage"] == 0
    assert hinted["mistake_id"] is None


async def test_attempt_answer_comparison_ignores_case_and_spaces(client, ana, catalog):
    r = await attempt(client, ana, catalog["question_ids"][0], "  b ")
    assert r["is_correct"] is True


async def test_steps_require_a_previous_attempt(client, ana, catalog):
    q = catalog["question_ids"][0]
    denied = await client.get(f"/questions/{q}/solution", headers=auth(ana))
    assert denied.status_code == 403
    await attempt(client, ana, q, "A")
    ok = await client.get(f"/questions/{q}/solution", headers=auth(ana))
    assert ok.status_code == 200 and ok.json()["step_solution"] == "Passo a passo"


async def test_today_plan_uses_due_reviews_mistakes_and_unseen_questions(client, ana, catalog):
    await client.put(
        f"/enrollments/{catalog['subject_id']}",
        json={"exam_date": "2026-12-25", "daily_minutes": 20},
        headers=auth(ana),
    )
    await attempt(client, ana, catalog["question_ids"][0], "A")  # erro

    # revisao ainda nao venceu: nada de revisao hoje
    today = (await client.get("/today", headers=auth(ana))).json()
    assert today["minutes"] == {"review": 5, "new": 10, "correction": 5}
    assert today["review"] == []
    assert len(today["correction"]) == 1
    seen = catalog["question_ids"][0]
    assert seen not in [i["question_id"] for i in today["new"]]

    red = (await client.post("/today/redistribute", headers=auth(ana))).json()
    assert sum(red["minutes"].values()) <= 20
    assert red["minutes"]["review"] == 0  # sem itens, minutos migram


async def test_data_is_isolated_between_users(client, ana, bia, catalog):
    q = catalog["question_ids"][0]
    await attempt(client, ana, q, "A")
    assert (await client.get("/mistakes", headers=auth(bia))).json() == []
    assert (await client.get(f"/questions/{q}/solution", headers=auth(bia))).status_code == 403
    mid = (await client.get("/mistakes", headers=auth(ana))).json()[0]["id"]
    r = await client.post(f"/mistakes/{mid}/confirm", json={}, headers=auth(bia))
    assert r.status_code == 404
    stats = (await client.get("/stats/topics", headers=auth(bia))).json()
    assert stats == []


async def test_first_try_rate_counts_only_unseen_questions_on_topics_with_past_mistakes(
    client, ana, catalog
):
    q = catalog["question_ids"]
    empty = (await client.get("/stats/first-try-rate", headers=auth(ana))).json()
    assert empty == {"total": 0, "correct": 0, "rate": None}

    await attempt(client, ana, q[0], "A")  # erro cria historico no assunto
    await attempt(client, ana, q[1], "B")  # inedita, sem dica, acerto -> conta
    await attempt(client, ana, q[2], "B", hint=True)  # com dica -> nao conta
    await attempt(client, ana, q[0], "B")  # repeticao -> nao conta

    r = (await client.get("/stats/first-try-rate", headers=auth(ana))).json()
    assert r == {"total": 1, "correct": 1, "rate": 1.0}

    topics = (await client.get("/stats/topics", headers=auth(ana))).json()
    assert topics[0]["attempts"] == 4 and topics[0]["correct"] == 3


async def test_concurrent_first_attempts_on_same_topic_do_not_fail(client, ana, catalog):
    """Dois envios simultaneos no mesmo assunto (duplo toque) criam a revisao uma unica vez."""
    q = catalog["question_ids"]
    results = await asyncio.gather(
        *(attempt(client, ana, q[i], "B") for i in range(3)), return_exceptions=True
    )
    assert not [r for r in results if isinstance(r, BaseException)], results


async def test_get_question_by_id_does_not_leak_answer(client, ana, catalog):
    qid = catalog["question_ids"][0]
    r = await client.get(f"/questions/{qid}", headers=auth(ana))
    assert r.status_code == 200
    assert r.json()["id"] == qid
    for hidden in ("correct_answer", "short_solution", "step_solution"):
        assert hidden not in r.text


async def test_get_question_of_other_users_subject_is_404(client, ana, bia):
    from estudos.core.db import SessionLocal
    from estudos.modules.questions.models import Question
    from estudos.modules.subjects.models import Subject, Topic

    ana_id = (await client.get("/me", headers=auth(ana))).json()["id"]
    async with SessionLocal() as s:
        subject = Subject(name="Privada", owner_id=ana_id)
        s.add(subject)
        await s.flush()
        topic = Topic(subject_id=subject.id, name="T")
        s.add(topic)
        await s.flush()
        q = Question(
            topic_id=topic.id,
            statement="?",
            choices=["a", "b"],
            correct_answer="a",
            short_solution="x",
            step_solution=None,
            source="teste",
        )
        s.add(q)
        await s.commit()
        qid = str(q.id)

    assert (await client.get(f"/questions/{qid}", headers=auth(ana))).status_code == 200
    assert (await client.get(f"/questions/{qid}", headers=auth(bia))).status_code == 404


async def test_topic_stats_include_subject(client, ana, catalog):
    await attempt(client, ana, catalog["question_ids"][0], "A")
    topics = (await client.get("/stats/topics", headers=auth(ana))).json()
    assert topics[0]["subject_id"] == catalog["subject_id"]
    assert topics[0]["subject_name"] == "Probabilidade"
