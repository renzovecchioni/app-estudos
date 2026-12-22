from datetime import UTC, datetime

import pytest

from estudos.modules.users import clock
from tests.conftest import auth


@pytest.fixture(autouse=True)
def fixed_now(monkeypatch):
    # 12:00 de 21/12/2026 em Sao Paulo (15:00 UTC)
    monkeypatch.setattr(clock, "utcnow", lambda: datetime(2026, 12, 21, 15, 0, tzinfo=UTC))


async def _enroll(client, tokens, subject_id, **body):
    r = await client.put(f"/enrollments/{subject_id}", json=body or {}, headers=auth(tokens))
    assert r.status_code == 200, r.text
    return r.json()


async def _exam(client, tokens, subject_id, title, exam_date):
    r = await client.post(
        "/exams",
        json={"subject_id": subject_id, "title": title, "exam_date": exam_date},
        headers=auth(tokens),
    )
    assert r.status_code == 201, r.text
    return r.json()


async def _today(client, tokens, **params):
    r = await client.get("/today", params=params, headers=auth(tokens))
    assert r.status_code == 200, r.text
    return r.json()


async def test_days_to_exam_from_next_upcoming_exam(client, ana, catalog):
    sid = catalog["subject_id"]
    await _enroll(client, ana, sid)
    await _exam(client, ana, sid, "Final", "2027-01-20")
    await _exam(client, ana, sid, "P1", "2026-12-28")
    body = await _today(client, ana)
    assert (body["exam_title"], body["exam_date"], body["days_to_exam"]) == (
        "P1",
        "2026-12-28",
        7,
    )


async def test_past_exam_is_ignored_and_days_to_exam_is_null(client, ana, catalog):
    sid = catalog["subject_id"]
    await _enroll(client, ana, sid)
    await _exam(client, ana, sid, "Velha", "2026-12-20")
    body = await _today(client, ana)
    assert (body["exam_title"], body["exam_date"], body["days_to_exam"]) == (None, None, None)


async def test_today_without_exams_has_null_countdown_and_no_error(client, ana, catalog):
    await _enroll(client, ana, catalog["subject_id"])
    body = await _today(client, ana)
    assert (body["exam_title"], body["exam_date"], body["days_to_exam"]) == (None, None, None)
    assert body["daily_minutes"] == 20


async def test_deleted_exam_removes_countdown(client, ana, catalog):
    sid = catalog["subject_id"]
    await _enroll(client, ana, sid)
    exam = await _exam(client, ana, sid, "P1", "2026-12-28")
    assert (await _today(client, ana))["days_to_exam"] == 7
    await client.delete(f"/exams/{exam['id']}", headers=auth(ana))
    assert (await _today(client, ana))["days_to_exam"] is None


async def test_exam_today_local_counts_zero_days(client, ana, catalog, monkeypatch):
    await client.patch("/me", json={"timezone": "Asia/Tokyo"}, headers=auth(ana))
    # 23h UTC de 21/12 = 08h de 22/12 em Toquio
    monkeypatch.setattr(clock, "utcnow", lambda: datetime(2026, 12, 21, 23, 0, tzinfo=UTC))
    sid = catalog["subject_id"]
    await _enroll(client, ana, sid)
    await _exam(client, ana, sid, "Hoje", "2026-12-22")
    body = await _today(client, ana)
    assert (body["exam_title"], body["days_to_exam"]) == ("Hoje", 0)


async def test_default_subject_is_the_one_with_nearest_exam(client, ana, catalog):
    first = catalog["subject_id"]
    other = (await client.post("/subjects", json={"name": "Outra"}, headers=auth(ana))).json()
    await _enroll(client, ana, first)
    await _enroll(client, ana, other["id"])
    await _exam(client, ana, first, "Longe", "2027-02-01")
    await _exam(client, ana, other["id"], "Perto", "2026-12-23")
    assert (await _today(client, ana))["subject_id"] == other["id"]
    # sem prova futura em nenhuma, vale a matricula mais antiga
    only = (await client.post("/subjects", json={"name": "Sem prova"}, headers=auth(ana))).json()
    await _enroll(client, ana, only["id"])
    assert (await _today(client, ana, subject_id=only["id"]))["subject_id"] == only["id"]


async def test_enrollment_without_exam_goes_last(client, ana, catalog):
    other = (await client.post("/subjects", json={"name": "Sem prova"}, headers=auth(ana))).json()
    await _enroll(client, ana, other["id"])  # matriculada primeiro, sem prova
    await _enroll(client, ana, catalog["subject_id"])
    await _exam(client, ana, catalog["subject_id"], "P1", "2026-12-30")
    assert (await _today(client, ana))["subject_id"] == catalog["subject_id"]


async def test_card_exam_date_is_next_exam(client, ana, catalog):
    sid = catalog["subject_id"]
    await _enroll(client, ana, sid)
    r = await client.get("/learn/subjects", headers=auth(ana))
    assert r.json()[0]["exam_date"] is None
    await _exam(client, ana, sid, "Final", "2027-01-20")
    await _exam(client, ana, sid, "P1", "2026-12-28")
    await _exam(client, ana, sid, "Velha", "2026-12-01")
    r = await client.get("/learn/subjects", headers=auth(ana))
    assert r.json()[0]["exam_date"] == "2026-12-28"


async def test_enrollment_put_ignores_exam_date_field(client, ana, catalog):
    sid = catalog["subject_id"]
    body = await _enroll(client, ana, sid, exam_date="2026-12-25", daily_minutes=30)
    assert body == {"subject_id": sid, "daily_minutes": 30}
    assert (await _today(client, ana))["days_to_exam"] is None
    listed = await client.get("/enrollments", headers=auth(ana))
    assert listed.json() == [{"subject_id": sid, "daily_minutes": 30}]
