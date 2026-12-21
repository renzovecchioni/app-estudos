from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import select

from estudos.core.db import SessionLocal
from estudos.modules.attempts.models import Attempt
from estudos.modules.questions.models import Question
from estudos.modules.users.models import User
from tests.conftest import auth


async def _answer(client, tokens, question_id, answer):
    r = await client.post(
        "/attempts", json={"question_id": question_id, "answer": answer}, headers=auth(tokens)
    )
    assert r.status_code == 201, r.text


async def _list(client, tokens, subject_id, **params):
    return await client.get(
        f"/learn/subjects/{subject_id}/questions", params=params, headers=auth(tokens)
    )


async def _ids(client, tokens, subject_id, **params):
    r = await _list(client, tokens, subject_id, **params)
    assert r.status_code == 200, r.text
    return {q["id"] for q in r.json()}


async def test_scope_new_excludes_attempted(client, ana, catalog):
    q = catalog["question_ids"]
    await _answer(client, ana, q[0], "B")
    got = await _ids(client, ana, catalog["subject_id"], scope="new")
    assert got == {q[1], q[2]}


async def test_scope_wrong_uses_latest_attempt(client, ana, catalog):
    q = catalog["question_ids"]
    await _answer(client, ana, q[0], "A")  # errou
    await _answer(client, ana, q[0], "B")  # depois acertou -> fora
    await _answer(client, ana, q[1], "B")  # acertou
    await _answer(client, ana, q[1], "A")  # depois errou -> dentro
    await _answer(client, ana, q[2], "B")  # so acertou -> fora
    assert await _ids(client, ana, catalog["subject_id"], scope="wrong") == {q[1]}


async def test_scope_saved_and_saved_flag(client, ana, catalog):
    q = catalog["question_ids"]
    r = await client.put(f"/questions/{q[1]}/saved", headers=auth(ana))
    assert r.status_code == 204
    assert await _ids(client, ana, catalog["subject_id"], scope="saved") == {q[1]}
    flags = {x["id"]: x["saved"] for x in (await _list(client, ana, catalog["subject_id"])).json()}
    assert flags == {q[0]: False, q[1]: True, q[2]: False}


async def test_response_has_no_answer_key(client, ana, catalog):
    item = (await _list(client, ana, catalog["subject_id"])).json()[0]
    assert "correct_answer" not in item and "short_solution" not in item
    assert {"topic_name", "statement", "choices", "source", "license", "saved"} <= set(item)


async def test_topic_filter_and_foreign_topic_404(client, ana, catalog):
    topic = catalog["topic_id"]
    got = await _ids(client, ana, catalog["subject_id"], topic_id=topic)
    assert got == set(catalog["question_ids"])  # as 3 questoes sao do assunto principal
    other = catalog["other_topic_id"]
    assert await _ids(client, ana, catalog["subject_id"], topic_id=other) == set()
    own = (await client.post("/subjects", json={"name": "Minha"}, headers=auth(ana))).json()
    r = await _list(client, ana, own["id"], topic_id=topic)
    assert r.status_code == 404


async def test_limit_bounds_422(client, ana, catalog):
    for bad in (0, 101):
        assert (await _list(client, ana, catalog["subject_id"], limit=bad)).status_code == 422
    assert (await _list(client, ana, catalog["subject_id"], scope="x")).status_code == 422


async def test_custom_subject_never_lists_catalog_questions(client, ana, catalog):
    own = (await client.post("/subjects", json={"name": "Minha"}, headers=auth(ana))).json()
    assert (await _list(client, ana, own["id"])).json() == []


async def test_other_users_subject_is_404(client, ana, bia):
    own = (await client.post("/subjects", json={"name": "Minha"}, headers=auth(bia))).json()
    assert (await _list(client, ana, own["id"])).status_code == 404
    r = await client.get(f"/learn/subjects/{own['id']}/attempts", headers=auth(ana))
    assert r.status_code == 404


async def _insert_attempt(email, question_id, correct, created_at):
    async with SessionLocal() as s:
        uid = await s.scalar(select(User.id).where(User.email == email))
        s.add(
            Attempt(
                user_id=uid,
                question_id=UUID(str(question_id)),
                answer="B" if correct else "A",
                is_correct=correct,
                created_at=created_at,
            )
        )
        await s.commit()


async def test_history_order_truncation_and_isolation(client, ana, bia, catalog):
    q = catalog["question_ids"]
    long_text = "x" * 200
    async with SessionLocal() as s:
        question = await s.get(Question, UUID(q[0]))
        question.statement = long_text
        await s.commit()
    now = datetime.now(UTC)
    await _insert_attempt("ana@example.com", q[0], False, now - timedelta(hours=2))
    await _insert_attempt("ana@example.com", q[1], True, now - timedelta(hours=1))
    await _insert_attempt("bia@example.com", q[2], True, now)
    r = await client.get(f"/learn/subjects/{catalog['subject_id']}/attempts", headers=auth(ana))
    assert r.status_code == 200, r.text
    items = r.json()
    assert [i["question_id"] for i in items] == [q[1], q[0]]
    assert items[1]["statement"] == "x" * 140 + "…"
    assert items[0]["is_correct"] is True and items[0]["topic_name"]
    assert set(items[0]) == {
        "id", "question_id", "topic_name", "statement", "answer", "is_correct", "created_at"
    }  # fmt: skip


async def test_history_pagination(client, ana, catalog):
    q = catalog["question_ids"]
    now = datetime.now(UTC)
    for i, qid in enumerate(q):
        await _insert_attempt("ana@example.com", qid, True, now - timedelta(minutes=i))
    url = f"/learn/subjects/{catalog['subject_id']}/attempts"
    page1 = (await client.get(url, params={"limit": 2}, headers=auth(ana))).json()
    page2 = (await client.get(url, params={"limit": 2, "offset": 2}, headers=auth(ana))).json()
    assert [i["question_id"] for i in page1] == q[:2]
    assert [i["question_id"] for i in page2] == q[2:]
    for bad in ({"limit": 0}, {"limit": 101}, {"offset": -1}):
        assert (await client.get(url, params=bad, headers=auth(ana))).status_code == 422


async def test_offset_pages_through_all_questions_without_overlap(client, ana, catalog):
    async with SessionLocal() as s:
        s.add_all(
            Question(
                topic_id=UUID(catalog["topic_id"]),
                statement=f"Extra {i}",
                choices=["A", "B"],
                correct_answer="A",
                short_solution="x",
                source="teste-autoral",
            )
            for i in range(27)
        )
        await s.commit()  # 3 do catalogo + 27 = 30 questoes
    sid = catalog["subject_id"]
    first = (await _list(client, ana, sid, scope="all", limit=20, offset=0)).json()
    second = (await _list(client, ana, sid, scope="all", limit=20, offset=20)).json()
    third = (await _list(client, ana, sid, scope="all", limit=20, offset=40)).json()
    assert (len(first), len(second), len(third)) == (20, 10, 0)
    ids = [q["id"] for q in first + second]
    assert len(set(ids)) == 30


async def test_negative_offset_is_rejected(client, ana, catalog):
    r = await _list(client, ana, catalog["subject_id"], offset=-1)
    assert r.status_code == 422
