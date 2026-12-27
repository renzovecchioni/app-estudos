import asyncio
from datetime import UTC, date, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.db import SessionLocal
from estudos.modules.activity.models import ActivityDay
from estudos.modules.materials.models import Material
from estudos.modules.social.models import Post, PostAttachment
from estudos.modules.study.models import StudySession
from estudos.modules.subjects.models import Enrollment, Subject, Topic
from estudos.modules.users import clock
from estudos.modules.users.models import User
from tests.conftest import auth
from tests.imagens import make_jpeg, make_png, make_webp
from tests.test_follows import ADULT, MINOR, make_user

NOW = datetime(2026, 12, 21, 15, 0, tzinfo=UTC)  # 12h de 21/12 em Sao Paulo
TODAY = date(2026, 12, 21)
PDF = b"%PDF-1.4\n%fake body\n"
IMAGES = (make_png, make_jpeg, make_webp)
# Campos do `PostOut` (o POST devolve o post completo, como a leitura).
POST_OUT_KEYS = {
    "id",
    "author",
    "kind",
    "title",
    "body",
    "visibility",
    "audience",
    "subject",
    "topic",
    "attachments",
    "question",
    "achievement",
    "support_count",
    "comment_count",
    "answer_count",
    "supported_by_me",
    "saved_by_me",
    "status",
    "ai_generated",
    "created_at",
}


@pytest.fixture(autouse=True)
def fixed_now(monkeypatch):
    monkeypatch.setattr(clock, "utcnow", lambda: NOW)


async def upload(client, who, data: bytes | None = None, name="a.png", ctype="image/png") -> str:
    r = await client.post(
        "/files",
        files={"file": (name, data if data is not None else make_png(), ctype)},
        headers=auth(who),
    )
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def publish(client, who, **fields):
    body = {"kind": "text", "body": "Resolvi a lista de hoje", "visibility": "public", **fields}
    return await client.post("/posts", json=body, headers=auth(who))


async def author(client, name="ana", visibility="public"):
    return await make_user(client, name, visibility)


async def post_row(post_id: str) -> Post:
    async with SessionLocal() as s:
        return await s.get(Post, UUID(post_id))


async def count_posts(author_id: str | None = None) -> int:
    async with SessionLocal() as s:
        query = select(func.count()).select_from(Post)
        if author_id:
            query = query.where(Post.author_id == UUID(author_id))
        return await s.scalar(query)


async def seed_posts(author_id: str, n: int, *, age: timedelta = timedelta(0), deleted=False):
    async with SessionLocal() as s:
        when = datetime.now(UTC) - age
        s.add_all(
            [
                Post(
                    author_id=UUID(author_id),
                    kind="text",
                    body=f"semente {i}",
                    visibility="public",
                    created_at=when,
                    deleted_at=when if deleted else None,
                )
                for i in range(n)
            ]
        )
        await s.commit()


async def seed_streak(user_id: str, days: int) -> None:
    async with SessionLocal() as s:
        s.add_all(
            [
                ActivityDay(
                    user_id=UUID(user_id),
                    local_date=TODAY - timedelta(days=i),
                    studied_seconds=600,
                    questions_answered=0,
                )
                for i in range(days)
            ]
        )
        await s.commit()


async def seed_study(user_id: str, seconds: int, days_ago: int = 0) -> None:
    async with SessionLocal() as s:
        subject = Subject(name=f"Materia {uuid4().hex[:6]}", owner_id=None)
        s.add(subject)
        await s.flush()
        s.add(Enrollment(user_id=UUID(user_id), subject_id=subject.id))
        started = NOW - timedelta(days=days_ago)
        s.add(
            StudySession(
                user_id=UUID(user_id),
                subject_id=subject.id,
                started_at=started,
                ended_at=started + timedelta(seconds=seconds),
                studied_seconds=seconds,
                client_id=uuid4(),
            )
        )
        await s.commit()


QUESTION = {
    "statement": "Qual e P(A|B)?",
    "choices": ["P(A)P(B)", "P(A e B)/P(B)", "P(B|A)"],
    "correct_index": 1,
    "explanation": "Divida pela probabilidade da condicao.",
}


# --- um por tipo ----------------------------------------------------------------------------


@pytest.mark.parametrize(
    "kind", ["text", "doubt", "question", "summary", "material", "achievement", "routine"]
)
async def test_every_kind_creates_a_post(client, kind):
    ana = await author(client)
    await seed_streak(ana["id"], 3)
    file_ids = [await upload(client, ana)]
    extra = {
        "text": {"body": "Bom dia"},
        "doubt": {"title": "Duvida", "body": "Por que o denominador muda?"},
        "question": {"title": "Desafio", "question": QUESTION},
        "summary": {"title": "Resumo de limites"},
        "material": {
            "body": "Segue o material",
            "attachment_file_ids": [await upload(client, ana)],
        },
        "achievement": {"achievement_type": "streak"},
        "routine": {"attachment_file_ids": file_ids},
    }[kind]
    if kind == "achievement":
        extra["body"] = None
    r = await client.post(
        "/posts", json={"kind": kind, "visibility": "public", **extra}, headers=auth(ana)
    )
    assert r.status_code == 201, r.text
    body = r.json()
    assert set(body) == POST_OUT_KEYS and body["kind"] == kind
    row = await post_row(body["id"])
    assert row.author_id == UUID(ana["id"]) and row.kind == kind


async def test_post_is_stored_with_author_visibility_and_attachments_in_order(client):
    ana = await author(client)
    a, b = await upload(client, ana), await upload(client, ana, make_jpeg(), "b.jpg", "image/jpeg")
    r = await publish(client, ana, visibility="followers", attachment_file_ids=[b, a])
    assert r.status_code == 201, r.text
    row = await post_row(r.json()["id"])
    assert row.visibility == "followers" and row.deleted_at is None and row.hidden_at is None
    async with SessionLocal() as s:
        found = await s.execute(
            select(PostAttachment.file_id)
            .order_by(PostAttachment.position)
            .where(PostAttachment.post_id == row.id)
        )
        assert [str(f) for (f,) in found] == [b, a]


# --- quem pode publicar ---------------------------------------------------------------------


async def test_restricted_minor_is_403(client):
    ana = await make_user(client, "ana", "private", MINOR)
    r = await publish(client, ana)
    assert r.status_code == 403 and "menor" in r.json()["detail"].lower()
    assert await count_posts() == 0


async def test_no_birth_date_is_403_like_a_minor(client):
    ana = await make_user(client, "ana", "private", None)
    r = await publish(client, ana)
    assert r.status_code == 403 and "menor" in r.json()["detail"].lower()


async def test_no_username_is_403(client):
    ana = await make_user(client, None, "private", ADULT)
    r = await publish(client, ana)
    assert r.status_code == 403 and "usuario" in r.json()["detail"].lower()


async def test_private_profile_is_403(client):
    ana = await make_user(client, "ana", "private")
    r = await publish(client, ana)
    assert r.status_code == 403 and "privado" in r.json()["detail"].lower()


async def test_403_causes_are_distinct_and_minor_has_priority(client):
    minor = (await publish(client, await make_user(client, "mia", "private", MINOR))).json()
    nouser = (await publish(client, await make_user(client, None, "private", ADULT))).json()
    private = (await publish(client, await make_user(client, "ana", "private"))).json()
    assert len({minor["detail"], nouser["detail"], private["detail"]}) == 3
    # menor SEM username: vale a mensagem do menor
    both = await make_user(client, None, "private", MINOR)
    assert (await publish(client, both)).json()["detail"] == minor["detail"]


async def test_permission_is_checked_before_resources_are_looked_up(client):
    # Quem nao pode publicar recebe 403 mesmo apontando para recursos que nao existem
    # ou que sao de outros: nada revela a existencia deles.
    bia = await author(client, "bia")
    theirs = await upload(client, bia)
    ana = await make_user(client, "ana", "private")
    r = await publish(
        client,
        ana,
        attachment_file_ids=[theirs, str(uuid4())],
        subject_id=str(uuid4()),
        topic_id=str(uuid4()),
    )
    assert r.status_code == 403, r.text


async def test_followers_profile_only_accepts_followers_visibility(client):
    ana = await make_user(client, "ana", "followers")
    r = await publish(client, ana, visibility="public")
    assert r.status_code == 422 and "seguidores" in r.json()["detail"].lower()
    assert (await publish(client, ana, visibility="followers")).status_code == 201


async def test_public_profile_accepts_both_visibilities(client):
    ana = await author(client)
    assert (await publish(client, ana, visibility="public")).status_code == 201
    assert (await publish(client, ana, visibility="followers")).status_code == 201


async def test_visibility_is_required_and_validated(client):
    ana = await author(client)
    for body in (
        {"kind": "text", "body": "oi"},
        {"kind": "text", "body": "oi", "visibility": "private"},
    ):
        assert (await client.post("/posts", json=body, headers=auth(ana))).status_code == 422


# --- texto ----------------------------------------------------------------------------------


async def test_html_is_stored_and_kept_as_plain_text(client):
    ana = await author(client)
    html = "<script>alert(1)</script> **negrito** [x](javascript:1)"
    r = await publish(client, ana, title="<b>oi</b>", body=html)
    assert r.status_code == 201, r.text
    row = await post_row(r.json()["id"])
    assert row.body == html and row.title == "<b>oi</b>"


async def test_body_and_title_limits(client):
    ana = await author(client)
    assert (await publish(client, ana, body="x" * 5000)).status_code == 201
    assert (await publish(client, ana, body="x" * 5001)).status_code == 422
    assert (await publish(client, ana, title="t" * 120)).status_code == 201
    assert (await publish(client, ana, title="t" * 121)).status_code == 422


async def test_nul_character_is_422_not_500(client):
    ana = await author(client)
    assert (await publish(client, ana, body="oi\x00")).status_code == 422
    assert (await publish(client, ana, title="o\x00i")).status_code == 422


async def test_unknown_field_and_bad_kind_are_422(client):
    ana = await author(client)
    assert (await publish(client, ana, hidden_at="2026-01-01T00:00:00Z")).status_code == 422
    assert (await publish(client, ana, kind="video")).status_code == 422


@pytest.mark.parametrize("kind", ["text", "doubt", "summary", "material"])
async def test_post_without_body_title_or_attachment_is_422(client, kind):
    ana = await author(client)
    r = await client.post("/posts", json={"kind": kind, "visibility": "public"}, headers=auth(ana))
    assert r.status_code == 422, r.text
    r = await publish(client, ana, kind=kind, body="   ")
    assert r.status_code == 422, r.text


async def test_text_post_with_only_an_attachment_is_ok(client):
    ana = await author(client)
    img = await upload(client, ana)
    r = await client.post(
        "/posts",
        json={"kind": "text", "visibility": "public", "attachment_file_ids": [img]},
        headers=auth(ana),
    )
    assert r.status_code == 201, r.text
    assert (await post_row(r.json()["id"])).body is None


async def test_search_text_is_normalized_and_capped(client):
    ana = await author(client)
    r = await publish(
        client,
        ana,
        kind="question",
        title="Probabilidade CONDICIONAL",
        body="Éé Ãõ",
        question={"statement": "Qual é a Média?"},
    )
    assert r.status_code == 201, r.text
    assert (await post_row(r.json()["id"])).search_text == (
        "probabilidade condicional ee ao qual e a media?"
    )
    long = await publish(client, ana, body="Á" * 5000)
    assert (await post_row(long.json()["id"])).search_text == "a" * 400


# --- anexos ---------------------------------------------------------------------------------


async def test_four_attachments_ok_five_is_422(client):
    ana = await author(client)
    ids = [await upload(client, ana) for _ in range(5)]
    assert (await publish(client, ana, attachment_file_ids=ids)).status_code == 422
    assert (await publish(client, ana, attachment_file_ids=ids[:4])).status_code == 201


async def test_pdf_attachment_is_accepted(client):
    ana = await author(client)
    pdf = await upload(client, ana, PDF, "aula.pdf", "application/pdf")
    r = await publish(client, ana, kind="summary", attachment_file_ids=[pdf])
    assert r.status_code == 201, r.text


async def test_attachment_of_another_user_is_404(client):
    ana, bia = await author(client, "ana"), await author(client, "bia")
    theirs = await upload(client, bia)
    r = await publish(client, ana, attachment_file_ids=[theirs])
    assert r.status_code == 404, r.text
    assert (await publish(client, ana, attachment_file_ids=[str(uuid4())])).status_code == 404
    assert await count_posts() == 0


async def test_same_file_in_two_posts_is_409(client):
    ana = await author(client)
    img = await upload(client, ana)
    assert (await publish(client, ana, attachment_file_ids=[img])).status_code == 201
    r = await publish(client, ana, attachment_file_ids=[img])
    assert r.status_code == 409, r.text
    assert await count_posts() == 1


async def test_same_file_twice_in_the_list_is_422(client):
    ana = await author(client)
    img = await upload(client, ana)
    assert (await publish(client, ana, attachment_file_ids=[img, img])).status_code == 422


async def test_file_used_as_avatar_or_material_is_409(client, catalog):
    ana = await author(client)
    avatar, material = await upload(client, ana), await upload(client, ana)
    r = await client.put("/me/avatar", json={"file_id": avatar}, headers=auth(ana))
    assert r.status_code == 200, r.text
    r = await client.post(
        "/materials",
        json={
            "subject_id": catalog["subject_id"],
            "kind": "image",
            "title": "m",
            "file_id": material,
        },
        headers=auth(ana),
    )
    assert r.status_code == 201, r.text
    assert (await publish(client, ana, attachment_file_ids=[avatar])).status_code == 409
    assert (await publish(client, ana, attachment_file_ids=[material])).status_code == 409


async def test_file_attached_to_a_post_cannot_become_a_material(client, catalog):
    # A mesma regra no outro sentido: apagar o material apagaria o anexo do post.
    ana = await author(client)
    img = await upload(client, ana)
    assert (await publish(client, ana, attachment_file_ids=[img])).status_code == 201
    r = await client.post(
        "/materials",
        json={"subject_id": catalog["subject_id"], "kind": "image", "title": "m", "file_id": img},
        headers=auth(ana),
    )
    assert r.status_code == 409, r.text
    async with SessionLocal() as s:
        assert await s.scalar(select(func.count()).select_from(Material)) == 0


async def test_routine_requires_an_image(client):
    ana = await author(client)
    assert (await publish(client, ana, kind="routine", body="Minha semana")).status_code == 422
    pdf = await upload(client, ana, PDF, "r.pdf", "application/pdf")
    r = await publish(client, ana, kind="routine", attachment_file_ids=[pdf])
    assert r.status_code == 422, r.text
    img = await upload(client, ana)
    r = await publish(client, ana, kind="routine", attachment_file_ids=[pdf, img])
    assert r.status_code == 201, r.text


# --- questao --------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "question",
    [
        {**QUESTION, "choices": ["so uma"], "correct_index": 0},
        {**QUESTION, "choices": [str(i) for i in range(7)], "correct_index": 0},
        {**QUESTION, "choices": ["a", "a", "b"]},
        {**QUESTION, "choices": ["A", " a ", "b"]},
        {**QUESTION, "correct_index": 5},
        {**QUESTION, "correct_index": -1},
        {"statement": "Enunciado", "choices": ["a", "b"]},
        {"statement": "Enunciado", "correct_index": 0},
        {**QUESTION, "choices": ["a", ""]},
        {**QUESTION, "choices": ["a", "b" * 201], "correct_index": 0},
        {**QUESTION, "statement": ""},
        {**QUESTION, "statement": "e" * 1001},
        {**QUESTION, "explanation": "x" * 1001},
        {**QUESTION, "extra": 1},
    ],
)
async def test_invalid_question_is_422(client, question):
    ana = await author(client)
    r = await publish(client, ana, kind="question", question=question)
    assert r.status_code == 422, r.text
    assert await count_posts() == 0


async def test_question_limits_are_inclusive(client):
    ana = await author(client)
    six = {
        "statement": "e" * 1000,
        "choices": [f"{i}" + "c" * 199 for i in range(6)],
        "correct_index": 5,
        "explanation": "x" * 1000,
    }
    assert (await publish(client, ana, kind="question", question=six)).status_code == 201


async def test_open_question_without_choices_is_201(client):
    ana = await author(client)
    r = await publish(client, ana, kind="question", question={"statement": "Explique o limite."})
    assert r.status_code == 201, r.text
    stored = (await post_row(r.json()["id"])).question
    assert stored["statement"] == "Explique o limite." and stored["choices"] is None


async def test_multiple_choice_question_is_stored_with_the_key(client):
    ana = await author(client)
    r = await publish(client, ana, kind="question", question=QUESTION)
    assert r.status_code == 201, r.text
    assert (await post_row(r.json()["id"])).question == QUESTION


async def test_question_only_in_question_posts(client):
    ana = await author(client)
    r = await publish(client, ana, kind="text", question=QUESTION)
    assert r.status_code == 422, r.text


async def test_question_post_needs_something_to_say(client):
    ana = await author(client)
    r = await client.post(
        "/posts", json={"kind": "question", "visibility": "public"}, headers=auth(ana)
    )
    assert r.status_code == 422, r.text


# --- conquista ------------------------------------------------------------------------------


async def test_achievement_without_streak_is_422(client):
    ana = await author(client)
    await seed_streak(ana["id"], 2)
    r = await publish(client, ana, kind="achievement", body=None, achievement_type="streak")
    assert r.status_code == 422 and r.json()["detail"] == "Ainda nao ha o que compartilhar"
    assert await count_posts() == 0


async def test_achievement_with_three_day_streak(client):
    ana = await author(client)
    await seed_streak(ana["id"], 3)
    r = await client.post(
        "/posts",
        json={"kind": "achievement", "visibility": "public", "achievement_type": "streak"},
        headers=auth(ana),
    )
    assert r.status_code == 201, r.text
    row = await post_row(r.json()["id"])
    snap = row.achievement
    assert snap["type"] == "streak" and snap["value"] == 3 and snap["unit"] == "days"
    assert datetime.fromisoformat(snap["computed_at"]) == NOW
    assert row.body == "Sequência de 3 dias de estudo"


async def test_achievement_value_does_not_change_when_the_streak_grows(client):
    ana = await author(client)
    await seed_streak(ana["id"], 3)
    first = await client.post(
        "/posts",
        json={"kind": "achievement", "visibility": "public", "achievement_type": "streak"},
        headers=auth(ana),
    )
    await seed_streak_extra(ana["id"], [3, 4])
    assert (await client.get("/activity/streak", headers=auth(ana))).json()["current"] == 5
    row = await post_row(first.json()["id"])
    assert row.achievement["value"] == 3 and row.body == "Sequência de 3 dias de estudo"
    second = await client.post(
        "/posts",
        json={"kind": "achievement", "visibility": "public", "achievement_type": "streak"},
        headers=auth(ana),
    )
    assert (await post_row(second.json()["id"])).achievement["value"] == 5


async def seed_streak_extra(user_id: str, offsets: list[int]) -> None:
    async with SessionLocal() as s:
        s.add_all(
            ActivityDay(
                user_id=UUID(user_id),
                local_date=TODAY - timedelta(days=i),
                studied_seconds=600,
                questions_answered=0,
            )
            for i in offsets
        )
        await s.commit()


async def test_achievement_rejects_client_body_and_bad_type(client):
    ana = await author(client)
    await seed_streak(ana["id"], 3)
    for fields in (
        {"achievement_type": "streak", "body": "Sou o melhor"},
        {"achievement_type": "streak", "body": ""},
        {"achievement_type": "xp"},
        {},
    ):
        r = await client.post(
            "/posts",
            json={"kind": "achievement", "visibility": "public", **fields},
            headers=auth(ana),
        )
        assert r.status_code == 422, (fields, r.text)
    # `achievement_type` so existe em conquistas, e o retrato nunca vem do cliente
    assert (await publish(client, ana, achievement_type="streak")).status_code == 422
    r = await client.post(
        "/posts",
        json={
            "kind": "achievement",
            "visibility": "public",
            "achievement_type": "streak",
            "achievement": {"value": 99},
        },
        headers=auth(ana),
    )
    assert r.status_code == 422


async def test_week_study_achievement(client):
    ana = await author(client)
    body = {"kind": "achievement", "visibility": "public", "achievement_type": "week_study"}
    await seed_study(ana["id"], 59 * 60)
    assert (await client.post("/posts", json=body, headers=auth(ana))).status_code == 422
    await seed_study(ana["id"], 16 * 60 + 1, days_ago=6)  # 6 dias atras: ainda dentro dos 7
    r = await client.post("/posts", json=body, headers=auth(ana))
    assert r.status_code == 201, r.text
    snap = (await post_row(r.json()["id"])).achievement
    assert (snap["type"], snap["value"], snap["unit"]) == ("week_study", 75, "minutes")
    assert (await post_row(r.json()["id"])).body == "Estudei 1 h 15 min nos últimos 7 dias"


async def test_week_study_ignores_older_than_seven_local_days(client):
    ana = await author(client)
    await seed_study(ana["id"], 3600, days_ago=7)
    body = {"kind": "achievement", "visibility": "public", "achievement_type": "week_study"}
    assert (await client.post("/posts", json=body, headers=auth(ana))).status_code == 422


# --- materia e assunto ----------------------------------------------------------------------


async def test_catalog_and_own_subject_are_accepted(client, catalog):
    ana = await author(client)
    r = await publish(client, ana, subject_id=catalog["subject_id"], topic_id=catalog["topic_id"])
    assert r.status_code == 201, r.text
    row = await post_row(r.json()["id"])
    assert str(row.subject_id) == catalog["subject_id"] and str(row.topic_id) == catalog["topic_id"]
    own = await client.post("/subjects", json={"name": "Minha"}, headers=auth(ana))
    assert own.status_code == 201, own.text
    r = await publish(client, ana, subject_id=own.json()["id"])
    assert r.status_code == 201, r.text


async def test_topic_alone_fills_the_subject(client, catalog):
    ana = await author(client)
    r = await publish(client, ana, topic_id=catalog["topic_id"])
    assert r.status_code == 201, r.text
    assert str((await post_row(r.json()["id"])).subject_id) == catalog["subject_id"]


async def test_other_users_subject_is_404(client):
    ana, bia = await author(client, "ana"), await author(client, "bia")
    theirs = await client.post("/subjects", json={"name": "Da Bia"}, headers=auth(bia))
    assert theirs.status_code == 201, theirs.text
    r = await publish(client, ana, subject_id=theirs.json()["id"])
    assert r.status_code == 404, r.text
    assert (await publish(client, ana, subject_id=str(uuid4()))).status_code == 404
    assert (await publish(client, ana, topic_id=str(uuid4()))).status_code == 404


async def test_topic_of_another_subject_is_422(client, catalog):
    ana = await author(client)
    async with SessionLocal() as s:
        other = Subject(name="Calculo", owner_id=None)
        s.add(other)
        await s.flush()
        s.add(Topic(subject_id=other.id, name="Limites"))
        await s.commit()
        other_id = str(other.id)
    r = await publish(client, ana, subject_id=other_id, topic_id=catalog["topic_id"])
    assert r.status_code == 422, r.text


# --- limites --------------------------------------------------------------------------------


async def test_31st_post_in_24h_is_429(client):
    ana = await author(client)
    await seed_posts(ana["id"], 30)
    r = await publish(client, ana)
    assert r.status_code == 429, r.text
    assert await count_posts(ana["id"]) == 30


async def test_29_posts_still_allow_one_more_and_cap_is_per_user(client):
    ana, bia = await author(client, "ana"), await author(client, "bia")
    await seed_posts(ana["id"], 29)
    assert (await publish(client, ana)).status_code == 201
    assert (await publish(client, ana)).status_code == 429
    assert (await publish(client, bia)).status_code == 201


async def test_old_posts_do_not_count_but_deleted_ones_do(client):
    ana = await author(client)
    await seed_posts(ana["id"], 30, age=timedelta(hours=25))
    assert (await publish(client, ana)).status_code == 201
    bia = await author(client, "bia")
    await seed_posts(bia["id"], 30, deleted=True)  # apagar e repostar nao burla o teto
    assert (await publish(client, bia)).status_code == 429


@pytest.fixture
def slow_commit(monkeypatch):
    """Alarga a janela entre ler a contagem e gravar: sem o lock, todos passariam do teto."""
    original = AsyncSession.commit

    async def commit(self):
        await asyncio.sleep(0.15)
        await original(self)

    monkeypatch.setattr(AsyncSession, "commit", commit)


async def test_concurrent_posts_respect_daily_cap(client, slow_commit):
    ana = await author(client)
    await seed_posts(ana["id"], 29)
    results = await asyncio.gather(*[publish(client, ana, body=f"p{i}") for i in range(3)])
    assert sorted(r.status_code for r in results) == [201, 429, 429], [r.text for r in results]
    assert await count_posts(ana["id"]) == 30


async def test_concurrent_posts_with_the_same_file_attach_once(client, slow_commit):
    ana = await author(client)
    img = await upload(client, ana)
    results = await asyncio.gather(
        *[publish(client, ana, attachment_file_ids=[img]) for _ in range(3)]
    )
    assert sorted(r.status_code for r in results) == [201, 409, 409], [r.text for r in results]
    async with SessionLocal() as s:
        assert await s.scalar(select(func.count()).select_from(PostAttachment)) == 1


# --- idempotencia (`client_id`) --------------------------------------------------------------


async def test_repeated_client_id_returns_same_post(client):
    ana = await author(client)
    await seed_posts(ana["id"], 29)  # a vaga do dia e uma so: a repeticao nao passa pelo teto
    fields = {"client_id": str(uuid4()), "attachment_file_ids": [await upload(client, ana)]}
    first, again = await publish(client, ana, **fields), await publish(client, ana, **fields)
    assert (first.status_code, again.status_code) == (201, 201), again.text
    assert again.json() == first.json()
    assert await count_posts(ana["id"]) == 30


async def test_simultaneous_client_id_creates_one_post(client, slow_commit):
    ana = await author(client)
    fields = {"client_id": str(uuid4()), "attachment_file_ids": [await upload(client, ana)]}
    results = await asyncio.gather(*[publish(client, ana, **fields) for _ in range(3)])
    assert [r.status_code for r in results] == [201] * 3, [r.text for r in results]
    assert len({r.json()["id"] for r in results}) == 1
    assert await count_posts(ana["id"]) == 1


async def test_client_id_of_another_author_is_independent(client):
    ana, bia = await author(client, "ana"), await author(client, "bia")
    key = str(uuid4())
    mine = await publish(client, ana, body="da ana", client_id=key)
    theirs = await publish(client, bia, body="da bia", client_id=key)
    assert (mine.status_code, theirs.status_code) == (201, 201)
    assert theirs.json()["id"] != mine.json()["id"] and theirs.json()["body"] == "da bia"


async def test_repeat_of_a_deleted_post_is_404_and_of_a_hidden_one_is_under_review(client):
    ana = await author(client)
    deleted, hidden = str(uuid4()), str(uuid4())
    pid = (await publish(client, ana, client_id=deleted)).json()["id"]
    await client.delete(f"/posts/{pid}", headers=auth(ana))
    assert (await publish(client, ana, client_id=deleted)).status_code == 404

    pid = (await publish(client, ana, client_id=hidden)).json()["id"]
    async with SessionLocal() as s:
        await s.execute(update(Post).where(Post.id == UUID(pid)).values(hidden_at=NOW))
        await s.commit()
    r = await publish(client, ana, client_id=hidden)
    assert (r.status_code, r.json()["id"], r.json()["status"]) == (201, pid, "em_analise")
    assert await count_posts(ana["id"]) == 2


async def test_repeat_after_losing_permission_is_403(client):
    ana = await author(client)
    key = str(uuid4())
    assert (await publish(client, ana, client_id=key)).status_code == 201
    async with SessionLocal() as s:
        await s.execute(update(User).where(User.username == "ana").values(birth_date=None))
        await s.commit()
    assert (await publish(client, ana, client_id=key)).status_code == 403


async def test_posts_without_client_id_are_never_merged(client):
    ana = await author(client)
    ids = {(await publish(client, ana)).json()["id"] for _ in range(2)}
    assert len(ids) == 2
    assert (await publish(client, ana, client_id="abc")).status_code == 422


async def test_rate_limit_is_six_per_minute(client):
    ana = await author(client)
    for _ in range(6):
        assert (await publish(client, ana)).status_code == 201
    r = await publish(client, ana)
    assert r.status_code == 429 and "Retry-After" in r.headers
    assert await count_posts(ana["id"]) == 6


# --- autenticacao e exclusao ----------------------------------------------------------------


async def test_publish_and_delete_require_login(client):
    body = {"kind": "text", "body": "oi", "visibility": "public"}
    assert (await client.post("/posts", json=body)).status_code == 401
    assert (await client.delete(f"/posts/{uuid4()}")).status_code == 401


async def test_author_deletes_logically_and_repeating_is_204(client):
    ana = await author(client)
    pid = (await publish(client, ana)).json()["id"]
    r = await client.delete(f"/posts/{pid}", headers=auth(ana))
    assert r.status_code == 204 and r.content == b""
    first = (await post_row(pid)).deleted_at
    assert first is not None
    assert (await client.delete(f"/posts/{pid}", headers=auth(ana))).status_code == 204
    assert (await post_row(pid)).deleted_at == first  # a data original nao muda


async def test_deleting_someone_elses_post_is_404_and_changes_nothing(client):
    ana, bia = await author(client, "ana"), await author(client, "bia")
    pid = (await publish(client, ana)).json()["id"]
    assert (await client.delete(f"/posts/{pid}", headers=auth(bia))).status_code == 404
    assert (await post_row(pid)).deleted_at is None
    assert (await client.delete(f"/posts/{uuid4()}", headers=auth(ana))).status_code == 404


async def test_author_can_delete_even_after_becoming_unable_to_publish(client):
    ana = await author(client)
    pid = (await publish(client, ana)).json()["id"]
    async with SessionLocal() as s:
        await s.execute(update(User).where(User.username == "ana").values(birth_date=None))
        await s.commit()
    assert (await client.delete(f"/posts/{pid}", headers=auth(ana))).status_code == 204


# --- minimo aceito por tipo (fix round 1) ----------------------------------------------------


async def _bare(client, who, kind, **fields):
    return await client.post(
        "/posts", json={"kind": kind, "visibility": "public", **fields}, headers=auth(who)
    )


async def test_question_kind_requires_the_question_object(client):
    ana = await author(client)
    r = await _bare(client, ana, "question", title="Desafio", body="Tente resolver")
    assert r.status_code == 422, r.text
    img = await upload(client, ana)
    r = await _bare(client, ana, "question", attachment_file_ids=[img])
    assert r.status_code == 422, r.text
    assert await count_posts() == 0


async def test_question_object_alone_is_enough_content(client):
    ana = await author(client)
    r = await _bare(client, ana, "question", question={"statement": "Explique o limite."})
    assert r.status_code == 201, r.text
    r = await _bare(client, ana, "question", question=QUESTION)
    assert r.status_code == 201, r.text


async def test_text_needs_body_or_attachment_not_just_a_title(client):
    ana = await author(client)
    assert (await _bare(client, ana, "text", title="So titulo")).status_code == 422
    assert (await _bare(client, ana, "text", title="Titulo", body="  ")).status_code == 422
    assert (await _bare(client, ana, "text", body="So corpo")).status_code == 201
    img = await upload(client, ana)
    assert (await _bare(client, ana, "text", attachment_file_ids=[img])).status_code == 201


@pytest.mark.parametrize("kind", ["doubt", "summary", "material"])
async def test_minimum_content_of_doubt_summary_material(client, kind):
    ana = await author(client)
    assert (await _bare(client, ana, kind, title="So titulo")).status_code == 201
    assert (await _bare(client, ana, kind, body="So corpo")).status_code == 201
    img = await upload(client, ana)
    assert (await _bare(client, ana, kind, attachment_file_ids=[img])).status_code == 201
    assert (await _bare(client, ana, kind)).status_code == 422  # totalmente vazio
    assert (await _bare(client, ana, kind, title=" ", body="\n")).status_code == 422
