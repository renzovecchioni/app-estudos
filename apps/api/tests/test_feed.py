"""Feed: aba "Seguindo" (cursor) e aba "Para voce" (pontuacao em Python, paginas 0 a 4)."""

from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import insert

from estudos.core.db import SessionLocal
from estudos.modules.profiles.models import Follow
from estudos.modules.social.models import Comment, Post, PostSupport
from estudos.modules.subjects.models import Enrollment, Subject
from estudos.modules.users import clock
from estudos.modules.users.models import User
from tests.conftest import auth
from tests.queries import count_queries
from tests.test_follows import MINOR, make_user
from tests.test_posts_create import POST_OUT_KEYS
from tests.test_posts_read import accept, add_rows, follow, seed_posts, seed_rich_posts, set_post

NOW = datetime(2026, 12, 21, 12, tzinfo=UTC)
PAGE_KEYS = {"items", "next_cursor", "next_page"}


@pytest.fixture(autouse=True)
def fixed_now(monkeypatch):
    monkeypatch.setattr(clock, "utcnow", lambda: NOW)


async def get_feed(client, who, tab, **params):
    return await client.get("/feed", params={"tab": tab, **params}, headers=auth(who))


async def ids(client, who, tab, **params) -> list[str]:
    r = await get_feed(client, who, tab, **params)
    assert r.status_code == 200, r.text
    return [p["id"] for p in r.json()["items"]]


async def one_post(author_id: str, *, age: timedelta, **values) -> str:
    """Um post publico de `author_id` criado `age` antes do `NOW` fixo."""
    post_id = uuid4()
    await add_rows(
        Post,
        [
            {
                "id": post_id,
                "author_id": UUID(author_id),
                "kind": "text",
                "body": "post",
                "visibility": "public",
                "created_at": NOW - age,
                **values,
            }
        ],
    )
    return str(post_id)


async def make_fans(n: int) -> list[UUID]:
    """`n` usuarios inseridos direto (cadastrar pela API esbarra no limite por IP)."""
    rows = [
        {"id": uuid4(), "email": f"fa{i}-{uuid4().hex[:6]}@example.com", "password_hash": "x"}
        for i in range(n)
    ]
    await add_rows(User, rows)
    return [r["id"] for r in rows]


async def make_subject(name: str) -> str:
    async with SessionLocal() as s:
        subject = Subject(name=name, owner_id=None)
        s.add(subject)
        await s.commit()
        return str(subject.id)


async def enroll(user_id: str, subject_id: str) -> None:
    await add_rows(Enrollment, [{"user_id": UUID(user_id), "subject_id": UUID(subject_id)}])


# --- acesso e formato -----------------------------------------------------------------------


async def test_feed_requires_login(client):
    assert (await client.get("/feed", params={"tab": "following"})).status_code == 401


@pytest.mark.parametrize("tab", ["amigos", "", "FOLLOWING"])
async def test_invalid_tab_is_422(client, tab):
    me = await make_user(client, "eva")
    assert (await get_feed(client, me, tab)).status_code == 422


async def test_missing_tab_is_422(client):
    me = await make_user(client, "eva")
    assert (await client.get("/feed", headers=auth(me))).status_code == 422


@pytest.mark.parametrize("tab", ["following", "for_you"])
@pytest.mark.parametrize("page", ["-1", "abc", "1.5"])
async def test_invalid_page_is_422(client, tab, page):
    me = await make_user(client, "eva")
    assert (await get_feed(client, me, tab, page=page)).status_code == 422


@pytest.mark.parametrize("tab", ["following", "for_you"])
async def test_new_user_gets_an_empty_page(client, tab):
    me = await make_user(client, "eva")
    r = await get_feed(client, me, tab)
    assert r.status_code == 200, r.text
    assert r.json() == {"items": [], "next_cursor": None, "next_page": None}


async def test_page_shape_and_item_keys(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    await follow(client, bia, "ana")
    await one_post(ana["id"], age=timedelta(hours=1))
    for tab in ("following", "for_you"):
        r = await get_feed(client, bia, tab)
        assert set(r.json()) == PAGE_KEYS
        assert len(r.json()["items"]) == 1
        assert set(r.json()["items"][0]) == POST_OUT_KEYS


# --- seguindo -------------------------------------------------------------------------------


async def test_following_has_own_and_followed_posts_newest_first(client):
    me = await make_user(client, "eva", "public")
    ana = await make_user(client, "ana", "public")
    cadu = await make_user(client, "cadu", "public")
    await follow(client, me, "ana")
    mine = await one_post(me["id"], age=timedelta(hours=3))
    hers = await one_post(ana["id"], age=timedelta(hours=2))
    await one_post(cadu["id"], age=timedelta(hours=1))  # nao segue o Cadu
    newest = await one_post(ana["id"], age=timedelta(minutes=5))
    assert await ids(client, me, "following") == [newest, hers, mine]


async def test_following_waits_for_pending_follows(client):
    me = await make_user(client, "eva")
    dan = await make_user(client, "dan", "followers")
    assert await follow(client, me, "dan") == "pending"
    await one_post(dan["id"], age=timedelta(hours=1), visibility="followers")
    assert await ids(client, me, "following") == []
    await accept(client, dan, me)
    assert len(await ids(client, me, "following")) == 1


async def test_following_hides_what_visibility_hides(client):
    me = await make_user(client, "eva")
    ana = await make_user(client, "ana", "public")
    await follow(client, me, "ana")
    visible = await one_post(ana["id"], age=timedelta(hours=1))
    hidden = await one_post(ana["id"], age=timedelta(hours=2))
    deleted = await one_post(ana["id"], age=timedelta(hours=3))
    await set_post(hidden, hidden_at=NOW)
    await set_post(deleted, deleted_at=NOW)
    assert await ids(client, me, "following") == [visible]
    # Perfil virou privado: tudo some, mesmo seguindo.
    await client.patch("/me", json={"profile_visibility": "private"}, headers=auth(ana))
    assert await ids(client, me, "following") == []


async def test_following_blocked_author_disappears(client):
    me = await make_user(client, "eva")
    ana = await make_user(client, "ana", "public")
    await follow(client, me, "ana")
    await one_post(ana["id"], age=timedelta(hours=1))
    assert len(await ids(client, me, "following")) == 1
    # O bloqueio remove o seguimento; mesmo se a linha voltasse, o predicado esconde o post.
    await client.put(f"/blocks/{ana['id']}", headers=auth(me))
    async with SessionLocal() as s:
        await s.execute(
            insert(Follow).values(
                follower_id=UUID(me["id"]), followee_id=UUID(ana["id"]), status="accepted"
            )
        )
        await s.commit()
    assert await ids(client, me, "following") == []


async def test_following_shows_own_hidden_post_as_in_review(client):
    me = await make_user(client, "eva", "public")
    mine = await one_post(me["id"], age=timedelta(hours=1))
    await set_post(mine, hidden_at=NOW)
    items = (await get_feed(client, me, "following")).json()["items"]
    assert [(p["id"], p["status"]) for p in items] == [(mine, "em_analise")]


async def test_following_cursor_neither_repeats_nor_skips(client):
    me = await make_user(client, "eva")
    ana = await make_user(client, "ana", "public")
    await follow(client, me, "ana")
    created = await seed_posts(ana["id"], 25, start=NOW - timedelta(hours=1))
    first = (await get_feed(client, me, "following")).json()
    assert [p["id"] for p in first["items"]] == created[:20]
    assert first["next_cursor"] is not None and first["next_page"] is None
    second = (await get_feed(client, me, "following", cursor=first["next_cursor"])).json()
    assert [p["id"] for p in second["items"]] == created[20:]
    assert second["next_cursor"] is None and second["next_page"] is None


async def test_following_cursor_with_equal_timestamps(client):
    me = await make_user(client, "eva")
    ana = await make_user(client, "ana", "public")
    await follow(client, me, "ana")
    same = NOW - timedelta(hours=1)
    await add_rows(
        Post,
        [
            {
                "id": uuid4(),
                "author_id": UUID(ana["id"]),
                "kind": "text",
                "body": f"post {i}",
                "visibility": "public",
                "created_at": same,
            }
            for i in range(25)
        ],
    )
    first = (await get_feed(client, me, "following")).json()
    second = (await get_feed(client, me, "following", cursor=first["next_cursor"])).json()
    seen = [p["id"] for p in first["items"] + second["items"]]
    assert len(seen) == 25 and len(set(seen)) == 25
    assert seen == sorted(seen, key=UUID, reverse=True)  # desempate por id, decrescente
    assert second["next_cursor"] is None


async def test_following_invalid_cursor_is_422(client):
    me = await make_user(client, "eva")
    r = await get_feed(client, me, "following", cursor="lixo")
    assert r.status_code == 422 and r.json() == {"detail": "Cursor invalido"}


async def test_following_ignores_page_and_for_you_ignores_cursor(client):
    me = await make_user(client, "eva")
    ana = await make_user(client, "ana", "public")
    await follow(client, me, "ana")
    post = await one_post(ana["id"], age=timedelta(hours=1))
    assert await ids(client, me, "following", page=3) == [post]
    assert await ids(client, me, "for_you", cursor="lixo") == [post]


# --- para voce: quem entra ------------------------------------------------------------------


async def test_for_you_excludes_own_blocked_hidden_deleted_and_not_allowed(client):
    me = await make_user(client, "eva", "public")
    ana = await make_user(client, "ana", "public")
    blocked = await make_user(client, "bloq", "public")
    shy = await make_user(client, "shy", "private")
    dan = await make_user(client, "dan", "followers")
    await one_post(me["id"], age=timedelta(hours=1))  # proprio
    await one_post(blocked["id"], age=timedelta(hours=1))
    await client.put(f"/blocks/{blocked['id']}", headers=auth(me))
    await one_post(shy["id"], age=timedelta(hours=1))  # perfil privado
    await one_post(dan["id"], age=timedelta(hours=1), visibility="followers")  # perfil followers
    await one_post(ana["id"], age=timedelta(hours=1), visibility="followers")  # nao seguido
    hidden = await one_post(ana["id"], age=timedelta(hours=1))
    deleted = await one_post(ana["id"], age=timedelta(hours=1))
    await set_post(hidden, hidden_at=NOW)
    await set_post(deleted, deleted_at=NOW)
    ok = await one_post(ana["id"], age=timedelta(hours=1))
    assert await ids(client, me, "for_you") == [ok]


async def test_for_you_shows_followers_only_post_of_followed_author(client):
    me = await make_user(client, "eva")
    ana = await make_user(client, "ana", "public")
    await follow(client, me, "ana")
    mine_only = await one_post(ana["id"], age=timedelta(hours=1), visibility="followers")
    assert await ids(client, me, "for_you") == [mine_only]


async def test_for_you_window_is_14_days(client):
    me = await make_user(client, "eva")
    ana = await make_user(client, "ana", "public")
    inside = await one_post(ana["id"], age=timedelta(days=13, hours=23))
    await one_post(ana["id"], age=timedelta(days=15))
    assert await ids(client, me, "for_you") == [inside]


# --- para voce: ordem -----------------------------------------------------------------------


async def test_for_you_prefers_enrolled_subject(client):
    me = await make_user(client, "eva")
    ana = await make_user(client, "ana", "public")
    mine, other = await make_subject("Probabilidade"), await make_subject("Historia")
    await enroll(me["id"], mine)
    same_age = timedelta(hours=5)
    other_post = await one_post(ana["id"], age=same_age, subject_id=UUID(other))
    mine_post = await one_post(ana["id"], age=same_age, subject_id=UUID(mine))
    # `other_post` e mais novo por 1 s e perderia no desempate: so a materia o vira.
    await set_post(other_post, created_at=NOW - same_age + timedelta(seconds=1))
    assert await ids(client, me, "for_you") == [mine_post, other_post]


async def test_for_you_prefers_recent_over_old(client):
    me = await make_user(client, "eva")
    ana = await make_user(client, "ana", "public")
    old = await one_post(ana["id"], age=timedelta(hours=30))
    recent = await one_post(ana["id"], age=timedelta(hours=2))
    older = await one_post(ana["id"], age=timedelta(days=5))
    assert await ids(client, me, "for_you") == [recent, old, older]


async def test_for_you_prefers_followed_author(client):
    me = await make_user(client, "eva")
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    await follow(client, me, "ana")
    stranger = await one_post(bia["id"], age=timedelta(hours=4))
    followed = await one_post(ana["id"], age=timedelta(hours=4) + timedelta(hours=1))
    assert await ids(client, me, "for_you") == [followed, stranger]  # +3 vence 1 h de idade


async def test_for_you_engagement_counts_supports_and_visible_comments_only(client):
    me = await make_user(client, "eva")
    ana = await make_user(client, "ana", "public")
    fans = await make_fans(4)
    # `liked` e 1 h mais velho (-0,2 ponto) e tem 4 apoios (+2).
    liked = await one_post(ana["id"], age=timedelta(hours=7))
    await add_rows(PostSupport, [{"user_id": f, "post_id": UUID(liked)} for f in fans])
    # `ghost` tem 6 comentarios, mas todos apagados ou ocultos: nao contam.
    ghost = await one_post(ana["id"], age=timedelta(hours=7, minutes=30))
    await add_rows(
        Comment,
        [
            {
                "id": uuid4(),
                "post_id": UUID(ghost),
                "author_id": fans[0],
                "body": "c",
                "deleted_at": NOW if i % 2 else None,
                "hidden_at": None if i % 2 else NOW,
            }
            for i in range(6)
        ],
    )
    plain = await one_post(ana["id"], age=timedelta(hours=6))
    assert await ids(client, me, "for_you") == [liked, plain, ghost]


async def test_for_you_engagement_is_capped_at_5(client):
    me = await make_user(client, "eva")
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    await follow(client, me, "bia")
    fans = await make_fans(12)
    # 12 apoios valem +6 sem teto, +5 com ele. `fan` (14 h): 7,08 + 5 = 12,08 (13,08 sem teto).
    # `followed` (agora): 10 + 3 = 13: so ganha do `fan` porque o teto existe.
    fan = await one_post(ana["id"], age=timedelta(hours=14))
    await add_rows(PostSupport, [{"user_id": f, "post_id": UUID(fan)} for f in fans])
    followed = await one_post(bia["id"], age=timedelta(0))
    assert await ids(client, me, "for_you") == [followed, fan]


# --- para voce: paginas e candidatos --------------------------------------------------------


async def test_for_you_pages(client):
    me = await make_user(client, "eva")
    ana = await make_user(client, "ana", "public")
    created = await seed_posts(ana["id"], 110, start=NOW - timedelta(minutes=1))
    seen: list[str] = []
    for page in range(5):
        r = (await get_feed(client, me, "for_you", page=page)).json()
        assert len(r["items"]) == 20 and r["next_cursor"] is None
        assert r["next_page"] == (page + 1 if page < 4 else None)
        seen += [p["id"] for p in r["items"]]
    assert seen == created[:100]  # mesma pontuacao e mais novo primeiro; sem repetir
    beyond = (await get_feed(client, me, "for_you", page=5)).json()
    assert beyond == {"items": [], "next_cursor": None, "next_page": None}
    far = (await get_feed(client, me, "for_you", page=10**12)).json()
    assert far == {"items": [], "next_cursor": None, "next_page": None}


async def test_for_you_last_partial_page_has_no_next_page(client):
    me = await make_user(client, "eva")
    ana = await make_user(client, "ana", "public")
    await seed_posts(ana["id"], 30, start=NOW - timedelta(minutes=1))
    first = (await get_feed(client, me, "for_you")).json()
    assert first["next_page"] == 1
    second = (await get_feed(client, me, "for_you", page=1)).json()
    assert len(second["items"]) == 10 and second["next_page"] is None
    assert (await get_feed(client, me, "for_you", page=2)).json()["items"] == []


async def test_for_you_only_scores_the_200_most_recent(client):
    me = await make_user(client, "eva")
    ana = await make_user(client, "ana", "public")
    subject = await make_subject("Probabilidade")
    await enroll(me["id"], subject)
    await seed_posts(ana["id"], 200, start=NOW - timedelta(minutes=1))
    # 201o mais recente, mas com materia (+5) e apoios (+5) ele lideraria se fosse pontuado.
    old = await one_post(ana["id"], age=timedelta(days=3), subject_id=UUID(subject))
    fans = await make_fans(10)
    await add_rows(PostSupport, [{"user_id": f, "post_id": UUID(old)} for f in fans])
    seen = [i for page in range(5) for i in await ids(client, me, "for_you", page=page)]
    assert old not in seen


# --- menor restrito -------------------------------------------------------------------------


async def test_restricted_minor_reads_for_you_but_following_is_empty(client):
    kid = await make_user(client, "kid", birth_date=MINOR)
    ana = await make_user(client, "ana", "public")
    public = await one_post(ana["id"], age=timedelta(hours=1))
    await one_post(ana["id"], age=timedelta(hours=2), visibility="followers")
    assert await ids(client, kid, "for_you") == [public]
    assert await ids(client, kid, "following") == []


async def test_following_is_empty_for_restricted_minor_even_with_old_follow_rows(client):
    kid = await make_user(client, "kid", birth_date=MINOR)
    ana = await make_user(client, "ana", "public")
    await one_post(ana["id"], age=timedelta(hours=1))
    async with SessionLocal() as s:  # seguimento antigo (de antes da idade mudar)
        await s.execute(
            insert(Follow).values(
                follower_id=UUID(kid["id"]), followee_id=UUID(ana["id"]), status="accepted"
            )
        )
        await s.commit()
    assert await ids(client, kid, "following") == []


async def test_user_without_birth_date_is_a_restricted_minor_in_the_feed(client):
    nodate = await make_user(client, "semdata", birth_date=None)
    ana = await make_user(client, "ana", "public")
    public = await one_post(ana["id"], age=timedelta(hours=1))
    assert await ids(client, nodate, "for_you") == [public]
    assert await ids(client, nodate, "following") == []


# --- numero de consultas --------------------------------------------------------------------


async def _measured(client, viewer, tab) -> tuple[int, int]:
    total, r = await count_queries(get_feed(client, viewer, tab))
    assert r.status_code == 200, r.text
    items = r.json()["items"]
    assert all(
        len(p["attachments"]) == 2
        and (p["support_count"], p["comment_count"], p["answer_count"]) == (1, 1, 1)
        and p["supported_by_me"]
        and p["saved_by_me"]
        and p["subject"]["name"] == "Fisica"
        for p in items
    )
    return total, len(items)


@pytest.mark.parametrize("tab", ["following", "for_you"])
async def test_feed_has_no_n_plus_one(client, tab):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    await follow(client, bia, "ana")
    await seed_rich_posts(ana["id"], 5, bia["id"])
    with_5, n = await _measured(client, bia, tab)
    assert n == 5
    await seed_rich_posts(ana["id"], 15, bia["id"], offset=5)
    with_20, n = await _measured(client, bia, tab)
    assert n == 20
    print(f"consultas ({tab}): {with_5} (5 posts), {with_20} (20 posts)")
    assert with_20 <= 8, with_20
    assert with_20 == with_5  # nao cresce com o numero de posts
