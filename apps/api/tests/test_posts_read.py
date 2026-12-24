"""Leitura de posts: detalhe, lista do perfil, questao, contadores, anexos e consultas."""

from datetime import UTC, date, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import insert, update

from estudos.core.db import SessionLocal
from estudos.modules.files.models import File
from estudos.modules.profiles.models import Follow
from estudos.modules.social import service as social_service
from estudos.modules.social.models import (
    Comment,
    Post,
    PostAnswer,
    PostAttachment,
    PostSupport,
    SavedPost,
)
from estudos.modules.subjects.models import Subject, Topic
from estudos.modules.users.models import User
from tests.conftest import auth
from tests.queries import count_queries
from tests.test_follows import MINOR, make_user
from tests.test_posts_create import POST_OUT_KEYS, QUESTION, publish, upload

NOT_FOUND = {"detail": "Post nao encontrado"}
FILE_NOT_FOUND = {"detail": "Arquivo nao encontrado"}
AUTHOR_KEYS = {"id", "username", "display_name", "avatar_file_id"}
QUESTION_KEYS = {"statement", "choices", "my_answer_index", "correct_index", "explanation"}


async def get_post(client, who, post_id):
    return await client.get(f"/posts/{post_id}", headers=auth(who))


async def profile_posts(client, who, username, cursor=None):
    params = {"cursor": cursor} if cursor else {}
    return await client.get(f"/profiles/{username}/posts", params=params, headers=auth(who))


async def follow(client, who, username):
    r = await client.put(f"/profiles/{username}/follow", headers=auth(who))
    assert r.status_code == 200, r.text
    return r.json()["status"]


async def accept(client, owner, follower):
    r = await client.post(f"/follow-requests/{follower['id']}/accept", headers=auth(owner))
    assert r.status_code == 204, r.text


async def set_post(post_id: str, **values) -> None:
    async with SessionLocal() as s:
        await s.execute(update(Post).where(Post.id == UUID(post_id)).values(**values))
        await s.commit()


async def add_rows(model, rows: list[dict]) -> None:
    async with SessionLocal() as s:
        await s.execute(insert(model), rows)
        await s.commit()


async def link(client, who, file_id):
    return await client.get(f"/files/{file_id}/link", headers=auth(who))


# --- detalhe --------------------------------------------------------------------------------


async def test_detail_has_every_field(client, catalog):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    await client.patch("/me", json={"display_name": "Ana"}, headers=auth(ana))
    file_id = await upload(client, ana)
    r = await publish(
        client,
        ana,
        kind="question",
        title="Desafio",
        body="Tente sem consultar",
        question=QUESTION,
        topic_id=catalog["topic_id"],
        attachment_file_ids=[file_id],
    )
    assert r.status_code == 201, r.text
    post_id = r.json()["id"]

    r = await get_post(client, bia, post_id)
    assert r.status_code == 200, r.text
    body = r.json()
    assert set(body) == POST_OUT_KEYS
    assert set(body["author"]) == AUTHOR_KEYS
    assert body["author"] == {
        "id": ana["id"],
        "username": "ana",
        "display_name": "Ana",
        "avatar_file_id": None,
    }
    assert body["id"] == post_id and body["kind"] == "question"
    assert body["title"] == "Desafio" and body["body"] == "Tente sem consultar"
    assert body["visibility"] == "public" and body["audience"] == "public"
    assert body["subject"] == {"id": catalog["subject_id"], "name": "Probabilidade"}
    assert body["topic"] == {"id": catalog["topic_id"], "name": "Probabilidade condicional"}
    assert body["attachments"] == [{"file_id": file_id, "mime": "image/png"}]
    assert set(body["question"]) == QUESTION_KEYS
    assert body["achievement"] is None
    assert body["support_count"] == body["comment_count"] == body["answer_count"] == 0
    assert body["supported_by_me"] is False and body["saved_by_me"] is False
    assert body["status"] == "visible"
    assert datetime.fromisoformat(body["created_at"]).tzinfo is not None


async def test_create_returns_the_full_post_out(client):
    ana = await make_user(client, "ana", "public")
    r = await publish(client, ana, kind="question", question=QUESTION)
    assert r.status_code == 201, r.text
    assert set(r.json()) == POST_OUT_KEYS
    # O autor ve o gabarito do que acabou de publicar.
    assert r.json()["question"]["correct_index"] == 1


async def test_unknown_post_is_404(client):
    ana = await make_user(client, "ana", "public")
    r = await get_post(client, ana, uuid4())
    assert r.status_code == 404 and r.json() == NOT_FOUND


async def test_detail_requires_login(client):
    assert (await client.get(f"/posts/{uuid4()}")).status_code == 401


# --- questao --------------------------------------------------------------------------------


async def test_question_hides_answer_until_answered(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = (await publish(client, ana, kind="question", question=QUESTION)).json()["id"]

    hidden = {
        "statement": QUESTION["statement"],
        "choices": QUESTION["choices"],
        "my_answer_index": None,
        "correct_index": None,
        "explanation": None,
    }
    assert (await get_post(client, bia, post_id)).json()["question"] == hidden
    # Nenhum outro caminho de leitura vaza o gabarito.
    listed = (await profile_posts(client, bia, "ana")).json()["items"]
    assert listed[0]["question"] == hidden
    assert "Divida" not in (await profile_posts(client, bia, "ana")).text

    author_view = (await get_post(client, ana, post_id)).json()["question"]
    assert author_view["correct_index"] == 1
    assert author_view["explanation"] == QUESTION["explanation"]
    assert author_view["my_answer_index"] is None

    await add_rows(
        PostAnswer, [{"user_id": UUID(bia["id"]), "post_id": UUID(post_id), "choice_index": 2}]
    )
    answered = (await get_post(client, bia, post_id)).json()
    assert answered["question"] == {
        **hidden,
        "my_answer_index": 2,
        "correct_index": 1,
        "explanation": QUESTION["explanation"],
    }
    assert answered["answer_count"] == 1
    # A resposta de um nao revela o gabarito para outro.
    cris = await make_user(client, "cris")
    assert (await get_post(client, cris, post_id)).json()["question"] == hidden


async def test_open_question_has_no_choices(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    q = {"statement": "Explique o teorema de Bayes"}
    post_id = (await publish(client, ana, kind="question", question=q)).json()["id"]
    view = (await get_post(client, bia, post_id)).json()["question"]
    assert view == {
        "statement": q["statement"],
        "choices": None,
        "my_answer_index": None,
        "correct_index": None,
        "explanation": None,
    }


# --- visibilidade ---------------------------------------------------------------------------


async def test_pending_follower_cannot_read_followers_post(client):
    ana = await make_user(client, "ana", "followers")
    bia = await make_user(client, "bia")
    post_id = (await publish(client, ana, visibility="followers")).json()["id"]
    assert await follow(client, bia, "ana") == "pending"
    r = await get_post(client, bia, post_id)
    assert r.status_code == 404 and r.json() == NOT_FOUND
    await accept(client, ana, bia)
    r = await get_post(client, bia, post_id)
    assert r.status_code == 200 and r.json()["audience"] == "followers"


async def test_followers_post_on_public_profile_needs_accepted_follow(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = (await publish(client, ana, visibility="followers")).json()["id"]
    assert (await get_post(client, bia, post_id)).status_code == 404
    assert await follow(client, bia, "ana") == "accepted"
    assert (await get_post(client, bia, post_id)).json()["audience"] == "followers"


async def test_author_sees_hidden_post_as_em_analise_and_others_get_404(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = (await publish(client, ana)).json()["id"]
    await set_post(post_id, hidden_at=datetime.now(UTC))
    own = await get_post(client, ana, post_id)
    assert own.status_code == 200 and own.json()["status"] == "em_analise"
    r = await get_post(client, bia, post_id)
    assert r.status_code == 404 and r.json() == NOT_FOUND


async def test_deleted_post_is_404_for_everyone_including_the_author(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = (await publish(client, ana)).json()["id"]
    assert (await client.delete(f"/posts/{post_id}", headers=auth(ana))).status_code == 204
    for who in (ana, bia):
        r = await get_post(client, who, post_id)
        assert r.status_code == 404 and r.json() == NOT_FOUND


@pytest.mark.parametrize("blocker", ["author", "viewer"])
async def test_block_in_either_direction_hides_the_post(client, blocker):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = (await publish(client, ana)).json()["id"]
    a, b = (ana, bia) if blocker == "author" else (bia, ana)
    assert (await client.put(f"/blocks/{b['id']}", headers=auth(a))).status_code == 204
    r = await get_post(client, bia, post_id)
    assert r.status_code == 404 and r.json() == NOT_FOUND
    assert "bloq" not in r.text.lower()


async def test_private_profile_hides_old_posts_and_author_sees_only_author(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = (await publish(client, ana)).json()["id"]
    await client.patch("/me", json={"profile_visibility": "private"}, headers=auth(ana))
    assert (await get_post(client, bia, post_id)).status_code == 404
    own = (await get_post(client, ana, post_id)).json()
    assert own["audience"] == "only_author" and own["visibility"] == "public"


async def test_author_turned_restricted_minor_disappears_for_others(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = (await publish(client, ana)).json()["id"]
    # Apagar a data de nascimento torna menor restrito: o perfil volta a privado.
    r = await client.patch("/me", json={"birth_date": None}, headers=auth(ana))
    assert r.status_code == 200 and r.json()["profile_visibility"] == "private"
    assert (await get_post(client, bia, post_id)).status_code == 404


async def test_author_without_username_follows_the_pure_rule(client):
    """A regra pura nao considera o username do autor: o post segue a audiencia efetiva.

    A foto so e exposta quando legivel (o autor participa da rede), como no perfil.
    """
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = (await publish(client, ana)).json()["id"]
    r = await client.patch("/me", json={"username": None}, headers=auth(ana))
    assert r.status_code == 200, r.text
    body = (await get_post(client, bia, post_id)).json()
    assert body["author"]["id"] == ana["id"] and body["author"]["username"] is None
    assert body["author"]["avatar_file_id"] is None


async def test_avatar_is_shown_only_when_readable(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    avatar = await upload(client, ana)
    assert (
        await client.put("/me/avatar", json={"file_id": avatar}, headers=auth(ana))
    ).status_code == 200
    post_id = (await publish(client, ana)).json()["id"]
    body = (await get_post(client, bia, post_id)).json()
    assert body["author"]["avatar_file_id"] == avatar
    assert (await link(client, bia, avatar)).status_code == 200


# --- contadores -----------------------------------------------------------------------------


async def test_counters_and_my_flags(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    cris = await make_user(client, "cris")
    post_id = (await publish(client, ana, kind="question", question=QUESTION)).json()["id"]
    pid, b, c = UUID(post_id), UUID(bia["id"]), UUID(cris["id"])
    await add_rows(PostSupport, [{"user_id": b, "post_id": pid}, {"user_id": c, "post_id": pid}])
    await add_rows(SavedPost, [{"user_id": b, "post_id": pid}])
    await add_rows(PostAnswer, [{"user_id": c, "post_id": pid, "choice_index": 0}])
    now = datetime.now(UTC)
    await add_rows(
        Comment,
        [
            {"id": uuid4(), "post_id": pid, "author_id": b, "body": "ok"},
            {"id": uuid4(), "post_id": pid, "author_id": c, "body": "eu tambem"},
            # Apagado e oculto nao contam.
            {"id": uuid4(), "post_id": pid, "author_id": c, "body": "x", "deleted_at": now},
            {"id": uuid4(), "post_id": pid, "author_id": c, "body": "y", "hidden_at": now},
        ],
    )
    as_bia = (await get_post(client, bia, post_id)).json()
    assert (as_bia["support_count"], as_bia["comment_count"], as_bia["answer_count"]) == (2, 2, 1)
    assert as_bia["supported_by_me"] is True and as_bia["saved_by_me"] is True
    assert as_bia["question"]["correct_index"] is None  # bia nao respondeu
    as_ana = (await get_post(client, ana, post_id)).json()
    assert as_ana["supported_by_me"] is False and as_ana["saved_by_me"] is False


# --- lista do perfil ------------------------------------------------------------------------


async def seed_posts(author_id: str, n: int, *, visibility="public", start: datetime) -> list[str]:
    rows = [
        {
            "id": uuid4(),
            "author_id": UUID(author_id),
            "kind": "text",
            "body": f"post {i}",
            "visibility": visibility,
            "created_at": start - timedelta(minutes=i),
        }
        for i in range(n)
    ]
    await add_rows(Post, rows)
    return [str(r["id"]) for r in rows]


async def test_profile_list_respects_visibility_and_cursor(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    start = datetime(2026, 12, 20, 12, tzinfo=UTC)
    public = await seed_posts(ana["id"], 25, start=start)
    only_followers = await seed_posts(
        ana["id"], 3, visibility="followers", start=start + timedelta(hours=1)
    )

    first = await profile_posts(client, bia, "ana")
    assert first.status_code == 200, first.text
    page = first.json()
    assert set(page) == {"items", "next_cursor"}
    assert [p["id"] for p in page["items"]] == public[:20]
    second = (await profile_posts(client, bia, "ana", page["next_cursor"])).json()
    assert [p["id"] for p in second["items"]] == public[20:]
    assert second["next_cursor"] is None

    # O dono ve tudo, os so para seguidores (mais novos) primeiro.
    own = (await profile_posts(client, ana, "ana")).json()["items"]
    assert [p["id"] for p in own] == only_followers + public[:17]


async def test_profile_list_is_404_when_profile_not_visible(client):
    ana = await make_user(client, "ana")  # privado
    bia = await make_user(client, "bia")
    r = await profile_posts(client, bia, "ana")
    assert r.status_code == 404
    assert (await profile_posts(client, bia, "ninguem")).json() == r.json()
    assert (await profile_posts(client, ana, "ana")).status_code == 200


async def test_profile_list_hides_hidden_and_deleted(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    ids = await seed_posts(ana["id"], 3, start=datetime(2026, 12, 20, tzinfo=UTC))
    await set_post(ids[0], hidden_at=datetime.now(UTC))
    await set_post(ids[1], deleted_at=datetime.now(UTC))
    assert [p["id"] for p in (await profile_posts(client, bia, "ana")).json()["items"]] == [ids[2]]
    own = (await profile_posts(client, ana, "ana")).json()["items"]
    assert [(p["id"], p["status"]) for p in own] == [(ids[0], "em_analise"), (ids[2], "visible")]


async def test_bad_cursor_is_422(client):
    ana = await make_user(client, "ana", "public")
    assert (await profile_posts(client, ana, "ana", "lixo")).status_code == 422


async def test_profile_posts_count_only_counts_what_the_visitor_sees(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    ids = await seed_posts(ana["id"], 4, start=datetime(2026, 12, 20, tzinfo=UTC))
    await seed_posts(ana["id"], 2, visibility="followers", start=datetime(2026, 12, 19, tzinfo=UTC))
    await set_post(ids[0], hidden_at=datetime.now(UTC))
    await set_post(ids[1], deleted_at=datetime.now(UTC))
    bia_view = (await client.get("/profiles/ana", headers=auth(bia))).json()
    assert bia_view["posts_count"] == 2
    own = (await client.get("/profiles/ana", headers=auth(ana))).json()
    assert own["posts_count"] == 5  # inclui o oculto e os so para seguidores; nao o apagado


# --- numero de consultas --------------------------------------------------------------------


async def seed_rich_posts(author_id: str, n: int, viewer_id: str, offset: int = 0) -> None:
    """`n` posts com materia, assunto, 2 anexos, apoios, comentarios, respostas e salvos."""
    async with SessionLocal() as s:
        subject = Subject(name="Fisica", owner_id=None)
        s.add(subject)
        await s.flush()
        topic = Topic(subject_id=subject.id, name="Cinematica")
        s.add(topic)
        await s.flush()
        aid, vid = UUID(author_id), UUID(viewer_id)
        start = datetime(2026, 12, 20, tzinfo=UTC)
        posts, files, atts, supports, comments, answers, saved = [], [], [], [], [], [], []
        for i in range(n):
            pid = uuid4()
            posts.append(
                {
                    "id": pid,
                    "author_id": aid,
                    "kind": "question",
                    "body": f"post {i}",
                    "visibility": "public",
                    "subject_id": subject.id,
                    "topic_id": topic.id,
                    "question": QUESTION,
                    "created_at": start - timedelta(minutes=offset + i),
                }
            )
            for pos in range(2):
                fid = uuid4()
                files.append(
                    {
                        "id": fid,
                        "owner_id": aid,
                        "storage_key": f"{aid}/{fid}.png",
                        "mime": "image/png",
                        "size_bytes": 1,
                        "sha256": "0" * 64,
                    }
                )
                atts.append({"post_id": pid, "position": pos, "file_id": fid})
            supports.append({"user_id": vid, "post_id": pid})
            saved.append({"user_id": vid, "post_id": pid})
            answers.append({"user_id": vid, "post_id": pid, "choice_index": 0})
            comments.append({"id": uuid4(), "post_id": pid, "author_id": vid, "body": "c"})
        await s.execute(insert(Post), posts)
        await s.execute(insert(File), files)
        for model, rows in (
            (PostAttachment, atts),
            (PostSupport, supports),
            (SavedPost, saved),
            (PostAnswer, answers),
            (Comment, comments),
        ):
            await s.execute(insert(model), rows)
        await s.commit()


async def _measured_listing(client, viewer) -> tuple[int, int]:
    total, r = await count_queries(profile_posts(client, viewer, "ana"))
    assert r.status_code == 200, r.text
    items = r.json()["items"]
    assert all(
        len(p["attachments"]) == 2
        and (p["support_count"], p["comment_count"], p["answer_count"]) == (1, 1, 1)
        and p["supported_by_me"]
        and p["saved_by_me"]
        and p["subject"]["name"] == "Fisica"
        and p["question"]["my_answer_index"] == 0
        for p in items
    )
    return total, len(items)


async def test_listing_has_no_n_plus_one(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    await seed_rich_posts(ana["id"], 5, bia["id"])
    with_5, n = await _measured_listing(client, bia)
    assert n == 5
    await seed_rich_posts(ana["id"], 15, bia["id"], offset=5)
    with_20, n = await _measured_listing(client, bia)
    assert n == 20
    print(f"consultas: {with_5} (5 posts), {with_20} (20 posts)")
    # Conta a requisicao inteira, inclusive carregar o usuario logado e conferir o perfil.
    assert with_20 <= 6, with_20
    assert with_20 == with_5  # nao cresce com o numero de posts


# --- anexos ---------------------------------------------------------------------------------


@pytest.mark.parametrize("change", ["deleted", "hidden", "private_profile", "block", "blocked"])
async def test_attachment_readable_while_post_visible(client, change):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    file_id = await upload(client, ana)
    post_id = (await publish(client, ana, attachment_file_ids=[file_id])).json()["id"]
    r = await link(client, bia, file_id)
    assert r.status_code == 200, r.text
    assert (await client.get(r.json()["path"])).status_code == 200

    if change == "deleted":
        await client.delete(f"/posts/{post_id}", headers=auth(ana))
    elif change == "hidden":
        await set_post(post_id, hidden_at=datetime.now(UTC))
    elif change == "private_profile":
        await client.patch("/me", json={"profile_visibility": "private"}, headers=auth(ana))
    elif change == "block":
        await client.put(f"/blocks/{bia['id']}", headers=auth(ana))
    else:
        await client.put(f"/blocks/{ana['id']}", headers=auth(bia))
    r = await link(client, bia, file_id)
    assert r.status_code == 404 and r.json() == FILE_NOT_FOUND
    # O dono continua lendo o proprio arquivo.
    assert (await link(client, ana, file_id)).status_code == 200


async def test_attachment_of_followers_post_needs_accepted_follow(client):
    ana = await make_user(client, "ana", "followers")
    bia = await make_user(client, "bia")
    file_id = await upload(client, ana)
    await publish(client, ana, visibility="followers", attachment_file_ids=[file_id])
    await follow(client, bia, "ana")
    assert (await link(client, bia, file_id)).status_code == 404
    await accept(client, ana, bia)
    assert (await link(client, bia, file_id)).status_code == 200


async def test_loose_file_of_someone_else_is_still_404(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    file_id = await upload(client, ana)
    await publish(client, ana)  # post sem o arquivo
    r = await link(client, bia, file_id)
    assert r.status_code == 404 and r.json() == FILE_NOT_FOUND


# --- visitante menor restrito ---------------------------------------------------------------


@pytest.mark.parametrize("new_birth", [MINOR, None], ids=["menor", "sem_data"])
async def test_viewer_turned_minor_loses_followers_posts_and_attachments(client, new_birth):
    ana = await make_user(client, "ana", "followers")
    bia = await make_user(client, "bia")
    file_id = await upload(client, ana)
    r = await publish(client, ana, visibility="followers", attachment_file_ids=[file_id])
    post_id = r.json()["id"]
    await follow(client, bia, "ana")
    await accept(client, ana, bia)
    assert (await get_post(client, bia, post_id)).status_code == 200
    assert (await link(client, bia, file_id)).status_code == 200

    r = await client.patch("/me", json={"birth_date": new_birth}, headers=auth(bia))
    assert r.status_code == 200, r.text
    r = await get_post(client, bia, post_id)
    assert r.status_code == 404 and r.json() == NOT_FOUND
    assert (await link(client, bia, file_id)).json() == FILE_NOT_FOUND


@pytest.mark.parametrize("kind", ["minor", "no_birth_date", "no_username"])
async def test_non_participant_with_stale_accepted_follow_sees_no_followers_post(client, kind):
    """Defesa em profundidade: mesmo com um `accepted` gravado direto no banco (dado
    inconsistente), quem nao participa da rede nao le posts so para seguidores."""
    ana = await make_user(client, "ana", "followers")
    bia = await make_user(client, "bia")
    file_id = await upload(client, ana)
    r = await publish(client, ana, visibility="followers", attachment_file_ids=[file_id])
    post_id = r.json()["id"]
    values = {
        "minor": {"birth_date": date(2015, 1, 1)},
        "no_birth_date": {"birth_date": None},
        "no_username": {"username": None},
    }[kind]
    async with SessionLocal() as s:
        await s.execute(update(User).where(User.id == UUID(bia["id"])).values(**values))
        await s.execute(
            insert(Follow).values(
                follower_id=UUID(bia["id"]), followee_id=UUID(ana["id"]), status="accepted"
            )
        )
        await s.commit()
    assert (await get_post(client, bia, post_id)).status_code == 404
    assert (await link(client, bia, file_id)).json() == FILE_NOT_FOUND


async def test_restricted_minor_still_sees_public_posts_and_own_posts(client):
    ana = await make_user(client, "ana", "public")
    kid = await make_user(client, "kid", birth_date=MINOR)
    public_id = (await publish(client, ana)).json()["id"]
    followers_id = (await publish(client, ana, visibility="followers")).json()["id"]
    assert (await get_post(client, kid, public_id)).json()["audience"] == "public"
    assert (await get_post(client, kid, followers_id)).status_code == 404
    # Post proprio (de antes de virar menor) continua visivel ao autor.
    own_id = uuid4()
    await add_rows(
        Post,
        [{"id": own_id, "author_id": UUID(kid["id"]), "kind": "text", "body": "meu",
          "visibility": "public"}],
    )  # fmt: skip
    r = await get_post(client, kid, own_id)
    assert r.status_code == 200 and r.json()["audience"] == "only_author"


# --- corrida entre a leitura e a montagem ---------------------------------------------------


@pytest.fixture
def post_vanishes(monkeypatch):
    """O post e apagado ou oculto por outra transacao depois de lido e antes de ser montado."""

    def install(**values):
        original = social_service.build_post_outs

        async def racing(session, viewer, posts):
            async with SessionLocal() as other:
                ids = [p.id for p in posts]
                await other.execute(update(Post).where(Post.id.in_(ids)).values(**values))
                await other.commit()
            return await original(session, viewer, posts)

        monkeypatch.setattr(social_service, "build_post_outs", racing)

    return install


@pytest.mark.parametrize("field", ["deleted_at", "hidden_at"])
async def test_detail_is_404_when_the_post_vanishes_before_being_built(
    client, post_vanishes, field
):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    post_id = (await publish(client, ana)).json()["id"]
    post_vanishes(**{field: datetime.now(UTC)})
    r = await get_post(client, bia, post_id)
    assert r.status_code == 404 and r.json() == {"detail": "Post nao encontrado"}


async def test_create_is_404_when_the_post_vanishes_before_being_built(client, post_vanishes):
    ana = await make_user(client, "ana", "public")
    post_vanishes(deleted_at=datetime.now(UTC))
    r = await publish(client, ana)
    assert r.status_code == 404 and r.json() == {"detail": "Post nao encontrado"}
