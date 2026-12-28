from datetime import UTC, date, datetime, timedelta

import pytest

from estudos.modules.users import clock
from estudos.modules.users.models import User
from tests.conftest import auth


def _day(offset: int) -> str:
    # O "hoje" do servidor e o do fuso do usuario (padrao Sao Paulo), nao o da maquina.
    today = clock.local_today(User(timezone="America/Sao_Paulo"))
    return (today + timedelta(days=offset)).isoformat()


async def _create(client, tokens, subject_id, title="P1", exam_date=None):
    return await client.post(
        "/exams",
        json={"subject_id": subject_id, "title": title, "exam_date": exam_date or _day(10)},
        headers=auth(tokens),
    )


def test_clock_local_today_respects_timezone():
    user = User(timezone="Asia/Tokyo")
    now = datetime(2026, 12, 21, 23, 0, tzinfo=UTC)  # 08:00 de 22/12 em Toquio
    assert clock.local_today(user, now) == date(2026, 12, 22)
    assert clock.local_today(User(timezone="America/Sao_Paulo"), now) == date(2026, 12, 21)


async def test_create_list_update_delete(client, ana, catalog):
    r = await _create(client, ana, catalog["subject_id"], title="  Prova 1  ")
    assert r.status_code == 201
    exam = r.json()
    assert exam["title"] == "Prova 1"
    assert exam["subject_name"] == "Probabilidade"
    assert exam["days_left"] == 10

    r = await client.get("/exams", headers=auth(ana))
    assert [e["id"] for e in r.json()] == [exam["id"]]

    r = await client.patch(
        f"/exams/{exam['id']}",
        json={"title": "Final", "exam_date": _day(20)},
        headers=auth(ana),
    )
    assert r.status_code == 200
    assert (r.json()["title"], r.json()["days_left"]) == ("Final", 20)

    assert (await client.delete(f"/exams/{exam['id']}", headers=auth(ana))).status_code == 204
    assert (await client.get("/exams?scope=all", headers=auth(ana))).json() == []


async def test_upcoming_sorted_ascending_and_past_descending(client, ana, catalog):
    sid = catalog["subject_id"]
    for title, off in [("tarde", 30), ("cedo", 2), ("velha", -40), ("recente", -3)]:
        assert (await _create(client, ana, sid, title, _day(off))).status_code == 201
    up = await client.get("/exams", headers=auth(ana))
    assert [e["title"] for e in up.json()] == ["cedo", "tarde"]
    past = await client.get("/exams?scope=past", headers=auth(ana))
    assert [e["title"] for e in past.json()] == ["recente", "velha"]
    allx = await client.get("/exams?scope=all", headers=auth(ana))
    assert len(allx.json()) == 4


async def test_days_left_negative_for_past(client, ana, catalog):
    r = await _create(client, ana, catalog["subject_id"], exam_date=_day(-4))
    assert r.json()["days_left"] == -4


async def test_scope_filters_use_local_today(client, ana, catalog, monkeypatch):
    await client.patch("/me", json={"timezone": "Asia/Tokyo"}, headers=auth(ana))
    # 23h UTC de 21/12 = 22/12 em Toquio: "hoje" local e 22/12, nao 21/12.
    monkeypatch.setattr(clock, "utcnow", lambda: datetime(2026, 12, 21, 23, 0, tzinfo=UTC))
    sid = catalog["subject_id"]
    await _create(client, ana, sid, "hoje", "2026-12-22")
    await _create(client, ana, sid, "ontem", "2026-12-21")
    up = await client.get("/exams?scope=upcoming", headers=auth(ana))
    assert [e["title"] for e in up.json()] == ["hoje"]
    assert up.json()[0]["days_left"] == 0
    past = await client.get("/exams?scope=past", headers=auth(ana))
    assert [e["title"] for e in past.json()] == ["ontem"]
    assert past.json()[0]["days_left"] == -1


async def test_other_users_subject_is_404(client, ana, bia):
    r = await client.post("/subjects", json={"name": "Minha"}, headers=auth(bia))
    assert r.status_code == 201
    assert (await _create(client, ana, r.json()["id"])).status_code == 404


async def test_other_users_exam_is_404(client, ana, bia, catalog):
    exam = (await _create(client, ana, catalog["subject_id"])).json()
    url = f"/exams/{exam['id']}"
    assert (await client.patch(url, json={"title": "x"}, headers=auth(bia))).status_code == 404
    assert (await client.delete(url, headers=auth(bia))).status_code == 404
    assert (await client.get("/exams?scope=all", headers=auth(bia))).json() == []
    # e a prova da ana continua intacta
    assert (await client.get("/exams", headers=auth(ana))).json()[0]["title"] == "P1"


async def test_limit_50_exams_is_409(client, ana, catalog):
    for i in range(50):
        assert (await _create(client, ana, catalog["subject_id"], f"P{i}")).status_code == 201
    assert (await _create(client, ana, catalog["subject_id"], "P50")).status_code == 409


@pytest.mark.parametrize(
    "title,exam_date",
    [
        ("", "2027-01-10"),
        ("   ", "2027-01-10"),
        ("x" * 81, "2027-01-10"),
        ("ok", "1999-12-31"),
        ("ok", _day(5 * 366)),
    ],
)
async def test_invalid_exam_is_422(client, ana, catalog, title, exam_date):
    r = await _create(client, ana, catalog["subject_id"], title, exam_date)
    assert r.status_code == 422


async def test_invalid_patch_is_422(client, ana, catalog):
    exam = (await _create(client, ana, catalog["subject_id"])).json()
    url = f"/exams/{exam['id']}"
    assert (await client.patch(url, json={"title": ""}, headers=auth(ana))).status_code == 422
    assert (
        await client.patch(url, json={"exam_date": "1990-01-01"}, headers=auth(ana))
    ).status_code == 422
    assert (await client.patch(url, json={"title": None}, headers=auth(ana))).status_code == 422


async def test_requires_login(client):
    assert (await client.get("/exams")).status_code == 401
    assert (await client.post("/exams", json={})).status_code == 401
