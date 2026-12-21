from estudos.core.db import SessionLocal
from estudos.modules.subjects.models import Subject, Topic
from tests.conftest import auth


async def _catalog_subject(name: str, topics: list[str]) -> None:
    async with SessionLocal() as s:
        subject = Subject(name=name, owner_id=None)
        s.add(subject)
        await s.flush()
        s.add_all([Topic(subject_id=subject.id, name=t) for t in topics])
        await s.commit()


async def _search(client, tokens, q: str | None = None):
    params = {} if q is None else {"q": q}
    r = await client.get("/subjects", params=params, headers=auth(tokens))
    assert r.status_code == 200, r.text
    return r.json()


async def test_search_ignores_accents_and_case(client, ana):
    await _catalog_subject("Matemática", ["Funções"])
    await _catalog_subject("Física", [])
    found = await _search(client, ana, "MATEMATICA")
    assert [s["name"] for s in found] == ["Matemática"]


async def test_search_matches_topic_and_reports_it(client, ana, catalog):
    found = await _search(client, ana, "CONDICIONAL")
    assert [s["name"] for s in found] == ["Probabilidade"]
    assert found[0]["matched_topics"] == ["Probabilidade condicional"]


async def test_search_never_returns_other_users_subjects(client, ana, bia):
    r = await client.post("/subjects", json={"name": "Segredo da Bia"}, headers=auth(bia))
    assert r.status_code == 201
    assert await _search(client, ana, "segredo") == []
    assert [s["name"] for s in await _search(client, bia, "segredo")] == ["Segredo da Bia"]


async def test_no_query_lists_all_visible_with_topic_count(client, ana, catalog):
    found = await _search(client, ana)
    assert len(found) == 1
    assert found[0]["topic_count"] == 2
    assert found[0]["matched_topics"] == []


async def test_blank_query_is_no_filter(client, ana, catalog):
    assert len(await _search(client, ana, "   ")) == 1
    assert len(await _search(client, ana, "")) == 1


async def test_wildcards_are_literal(client, ana, catalog):
    assert await _search(client, ana, "%") == []
    assert await _search(client, ana, "_") == []
