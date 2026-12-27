"""Fluxos que atravessam modulos: o que um grava, o outro precisa continuar mostrando."""

from datetime import UTC, date, datetime, timedelta
from uuid import UUID, uuid4

from sqlalchemy import func, select, update

from estudos.core.db import SessionLocal
from estudos.modules.ai.models import AiConsent
from estudos.modules.communities.models import CommunityMember
from estudos.modules.profiles.models import Follow
from estudos.modules.social.models import Comment, Post
from estudos.modules.users.models import User
from tests.ai_fakes import serialize
from tests.conftest import auth
from tests.test_channels import new_channel
from tests.test_communities import created
from tests.test_follows import MINOR, make_user, put_follow
from tests.test_messages import erase, pdf, sent
from tests.test_posts_create import PDF, publish
from tests.test_save_to_subject import new_post, own_subject, save_to


async def _get(client, who, path: str, **params):
    r = await client.get(path, params=params, headers=auth(who))
    assert r.status_code == 200, f"{path}: {r.status_code} {r.text}"
    return r.json()


async def _download(client, who, file_id: str) -> bytes:
    link = await _get(client, who, f"/files/{file_id}/link")
    r = await client.get(link["path"])
    assert r.status_code == 200, r.text
    return r.content


async def _enroll(client, who, subject_id: str) -> None:
    r = await client.put(
        f"/enrollments/{subject_id}", json={"daily_minutes": 20}, headers=auth(who)
    )
    assert r.status_code == 200, r.text


async def _wrong_answer(client, who, question_id: str) -> str:
    r = await client.post(
        "/attempts", json={"question_id": question_id, "answer": "A"}, headers=auth(who)
    )
    assert r.status_code == 201, r.text
    return r.json()["mistake_id"]


async def test_saved_post_attachment_survives_the_post(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    original = await pdf(client, ana)
    post_id = await new_post(client, ana, kind="material", attachment_file_ids=[original])
    r = await save_to(client, bia, post_id, await own_subject(client, bia))
    assert r.status_code == 201, r.text
    [saved] = r.json()

    r = await client.delete(f"/posts/{post_id}", headers=auth(ana))
    assert r.status_code == 204, r.text

    [material] = await _get(client, bia, "/materials")
    assert material["id"] == saved["id"] and material["file_id"] != original
    assert await _download(client, bia, material["file_id"]) == PDF


async def test_saved_channel_message_survives_the_message(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    community = (await created(client, ana))["id"]
    r = await client.post(f"/communities/{community}/join", headers=auth(bia))
    assert r.status_code == 200, r.text
    channel = await new_channel(client, ana, community)
    original = await pdf(client, ana)
    message = await sent(client, ana, channel, "Resumo da aula", attachment_file_ids=[original])
    sid = await own_subject(client, bia)
    r = await client.post(
        f"/messages/{message['id']}/save-to-subject",
        json={"subject_id": sid},
        headers=auth(bia),
    )
    assert r.is_success, r.text

    assert (await erase(client, ana, message["id"])).is_success

    [material] = await _get(client, bia, "/materials")
    assert material["body"] == "Resumo da aula" and material["file_id"] != original
    assert await _download(client, bia, material["file_id"]) == PDF


async def test_ai_badge_follows_the_tutor_answer_to_other_libraries(client, fake_llm):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    r = await client.put("/ai/consent", json={"accept": True}, headers=auth(ana))
    assert r.status_code == 200, r.text
    fake_llm.script.append("Divida pela probabilidade do evento dado.")
    r = await client.post("/ai/conversations", json={}, headers=auth(ana))
    assert r.status_code == 201, r.text
    r = await client.post(
        f"/ai/conversations/{r.json()['id']}/messages",
        json={"text": "Explique", "mode": "free"},
        headers=auth(ana),
    )
    assert r.status_code == 201, r.text
    answer = r.json()["assistant_message"]

    r = await client.post(
        f"/ai/messages/{answer['id']}/save-to-subject",
        json={"subject_id": await own_subject(client, ana)},
        headers=auth(ana),
    )
    assert r.status_code == 200, r.text
    assert r.json()["ai_generated"] is True

    r = await publish(client, ana, body=answer["content"], ai_message_id=answer["id"])
    assert r.status_code == 201, r.text
    post = r.json()
    assert post["ai_generated"] is True
    assert (await _get(client, bia, f"/posts/{post['id']}"))["ai_generated"] is True

    r = await save_to(client, bia, post["id"], await own_subject(client, bia))
    assert r.status_code == 201, r.text
    [material] = await _get(client, bia, "/materials")
    assert material["ai_generated"] is True


async def test_study_session_reaches_overviews_and_streak_once(client, ana, catalog):
    sid = catalog["subject_id"]
    await _enroll(client, ana, sid)
    now = datetime.now(UTC)
    body = {
        "client_id": str(uuid4()),
        "subject_id": sid,
        "started_at": (now - timedelta(minutes=5)).isoformat(),
        "ended_at": now.isoformat(),
        "studied_seconds": 300,
    }

    async def totals() -> tuple[int, int, int, int]:
        overview = await _get(client, ana, "/learn/overview")
        subject = await _get(client, ana, f"/learn/subjects/{sid}/overview")
        streak = await _get(client, ana, "/activity/streak")
        return (
            overview["studied_seconds_total"],
            subject["studied_seconds_total"],
            streak["current"],
            streak["active_days_total"],
        )

    assert await totals() == (0, 0, 0, 0)
    r = await client.post("/study-sessions", json=body, headers=auth(ana))
    assert r.status_code == 201, r.text
    assert await totals() == (300, 300, 1, 1)

    r = await client.post("/study-sessions", json=body, headers=auth(ana))
    assert r.status_code == 200, r.text
    assert await totals() == (300, 300, 1, 1)


async def test_wrong_answer_reaches_mistakes_and_today_only_for_its_author(
    client, ana, bia, catalog
):
    sid = catalog["subject_id"]
    await _enroll(client, ana, sid)
    await _enroll(client, bia, sid)
    mistake_id = await _wrong_answer(client, ana, catalog["question_ids"][0])

    assert [m["id"] for m in await _get(client, ana, "/mistakes")] == [mistake_id]
    today = await _get(client, ana, "/today")
    assert [c["mistake_id"] for c in today["correction"]] == [mistake_id]

    assert await _get(client, bia, "/mistakes") == []
    assert (await _get(client, bia, "/today"))["correction"] == []


async def test_restricted_minor_cannot_interact_and_tutor_gets_no_history(
    client, catalog, fake_llm
):
    ana = await make_user(client, "ana", "public")
    kid = await make_user(client, "kid", birth_date=MINOR)
    post_id = await new_post(client, ana)
    community = (await created(client, ana))["id"]
    await _wrong_answer(client, kid, catalog["question_ids"][0])

    assert (await publish(client, kid)).status_code == 403
    r = await client.post(f"/posts/{post_id}/comments", json={"body": "oi"}, headers=auth(kid))
    assert r.status_code == 403, r.text
    assert (await put_follow(client, kid, "ana")).status_code == 403
    r = await client.post(f"/communities/{community}/join", headers=auth(kid))
    # A comunidade publica nem existe para o menor restrito (ADR 0009): 404, nao 403.
    assert r.status_code == 404, r.text
    async with SessionLocal() as s:
        kid_id = UUID(kid["id"])
        for model, column in (
            (Post, Post.author_id),
            (Comment, Comment.author_id),
            (Follow, Follow.follower_id),
            (CommunityMember, CommunityMember.user_id),
        ):
            assert (
                await s.scalar(select(func.count()).select_from(model).where(column == kid_id)) == 0
            )

    r = await client.put(
        "/ai/consent", json={"accept": True, "use_history": True}, headers=auth(kid)
    )
    assert r.status_code == 403, r.text
    r = await client.put("/ai/consent", json={"accept": True}, headers=auth(kid))
    assert r.status_code == 200, r.text
    # Mesmo com a opcao gravada (quem ligou antes de virar menor), o historico nao sai.
    async with SessionLocal() as s:
        await s.execute(
            update(AiConsent).where(AiConsent.user_id == kid_id).values(use_history=True)
        )
        await s.commit()
    r = await client.post(
        "/ai/conversations", json={"subject_id": catalog["subject_id"]}, headers=auth(kid)
    )
    assert r.status_code == 201, r.text
    url = f"/ai/conversations/{r.json()['id']}/messages"

    async def history_was_sent() -> bool:
        fake_llm.script.append("ok")
        r = await client.post(url, json={"text": "Ajude", "mode": "free"}, headers=auth(kid))
        assert r.status_code == 201, r.text
        sent_request = serialize(fake_llm.requests[-1])
        return "Erros recentes" in sent_request or "Questao 0" in sent_request

    assert await history_was_sent() is False

    # Controle: a mesma conta, adulta e com a opcao ligada, leva o historico.
    async with SessionLocal() as s:
        await s.execute(update(User).where(User.id == kid_id).values(birth_date=date(1990, 4, 7)))
        await s.execute(
            update(AiConsent).where(AiConsent.user_id == kid_id).values(use_history=True)
        )
        await s.commit()
    assert await history_was_sent() is True
