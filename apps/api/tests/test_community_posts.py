"""Posts em comunidade: selo, audiencia inalterada, feed "Seguindo", "Para voce" e busca."""

from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select, update

from estudos.core.db import SessionLocal
from estudos.modules.communities.models import Community, CommunityMember
from estudos.modules.social import feed
from estudos.modules.social.models import Post, PostAttachment
from estudos.modules.social.ranking import FeedCandidate, rank
from estudos.modules.users.models import User
from tests.conftest import auth
from tests.queries import count_queries
from tests.test_communities import created, seed, set_member
from tests.test_feed import enroll, get_feed, ids, make_fans, make_subject, one_post
from tests.test_follows import ADULT, MINOR, make_user
from tests.test_posts_create import count_posts, post_row, publish, upload
from tests.test_posts_read import add_rows, follow, seed_rich_posts, set_post
from tests.test_search import found, search

NOT_FOUND = {"detail": "Comunidade nao encontrada"}


def hours_ago(hours: float) -> dict:
    """Data relativa ao `NOW` de `test_feed.one_post`, que os testes do feed fixam."""
    return {"age": timedelta(hours=hours)}


@pytest.fixture(autouse=True)
def fixed_now(monkeypatch):
    from estudos.modules.users import clock
    from tests.test_feed import NOW

    monkeypatch.setattr(clock, "utcnow", lambda: NOW)


async def get_post(client, who, post_id):
    return await client.get(f"/posts/{post_id}", headers=auth(who))


async def set_community(community_id: str, **values) -> None:
    async with SessionLocal() as s:
        await s.execute(
            update(Community).where(Community.id == UUID(community_id)).values(**values)
        )
        await s.commit()


async def set_user(who: dict, **values) -> None:
    async with SessionLocal() as s:
        await s.execute(update(User).where(User.id == UUID(who["id"])).values(**values))
        await s.commit()


# --- publicar -------------------------------------------------------------------------------


async def test_publish_with_community_shows_the_badge(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    community = await created(client, ana, name="ENEM 2027")
    badge = {"id": community["id"], "name": "ENEM 2027"}
    r = await publish(client, ana, community_id=community["id"])
    assert r.status_code == 201, r.text
    assert r.json()["community"] == badge
    post_id = r.json()["id"]
    assert str((await post_row(post_id)).community_id) == community["id"]
    # O selo vale para quem nao e membro: a comunidade e publica.
    assert (await get_post(client, bia, post_id)).json()["community"] == badge
    (item,) = (await get_feed(client, bia, "for_you")).json()["items"]
    assert item["community"] == badge


@pytest.mark.parametrize("role", ["member", "moderator", "admin"])
async def test_every_active_role_can_publish(client, role):
    ana = await make_user(client, "ana", "public")
    (community_id,) = await seed()
    await set_member(community_id, ana, role=role)
    assert (await publish(client, ana, community_id=community_id)).status_code == 201


@pytest.mark.parametrize("extra", [{}, {"community_id": None}])
async def test_publish_without_community_is_unchanged(client, extra):
    ana = await make_user(client, "ana", "public")
    r = await publish(client, ana, **extra)
    assert r.status_code == 201, r.text
    assert r.json().get("community") is None
    assert (await post_row(r.json()["id"])).community_id is None


async def test_invalid_community_id_is_422(client):
    ana = await make_user(client, "ana", "public")
    assert (await publish(client, ana, community_id="nao-e-uuid")).status_code == 422


async def _unusable_community(case: str, ana: dict) -> str:
    if case == "missing":
        return str(uuid4())
    if case == "private_member":
        return (await seed(visibility="private", member=ana))[0]
    if case == "private_stranger":
        return (await seed(visibility="private"))[0]
    if case == "deleted":
        return (await seed(member=ana, deleted_at=datetime(2026, 12, 2, tzinfo=UTC)))[0]
    (community_id,) = await seed()
    if case in ("pending", "banned"):
        # O papel da linha nao vale nada fora do estado `active`.
        await set_member(community_id, ana, status=case, role="admin")
    return community_id


@pytest.mark.parametrize(
    "case",
    ["missing", "private_member", "private_stranger", "deleted", "stranger", "pending", "banned"],
)
async def test_unusable_community_is_the_same_404_and_writes_nothing(client, case):
    ana = await make_user(client, "ana", "public")
    community_id = await _unusable_community(case, ana)
    file_id = await upload(client, ana)
    r = await publish(client, ana, community_id=community_id, attachment_file_ids=[file_id])
    assert (r.status_code, r.json()) == (404, NOT_FOUND)
    assert await count_posts() == 0
    async with SessionLocal() as s:
        assert await s.scalar(select(func.count()).select_from(PostAttachment)) == 0
    # O arquivo continua livre para outro post.
    assert (await publish(client, ana, attachment_file_ids=[file_id])).status_code == 201


async def test_removed_member_cannot_publish(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    community = await created(client, ana)
    await set_member(community["id"], bia)
    assert (await publish(client, bia, community_id=community["id"])).status_code == 201
    r = await client.delete(
        f"/communities/{community['id']}/members/{bia['id']}", headers=auth(ana)
    )
    assert r.status_code < 300, r.text
    r = await publish(client, bia, community_id=community["id"])
    assert (r.status_code, r.json()) == (404, NOT_FOUND)


@pytest.mark.parametrize("who", ["minor", "no_username", "private_profile"])
async def test_member_who_cannot_publish_gets_the_same_403_for_any_community(client, who):
    user = await make_user(
        client,
        None if who == "no_username" else "davi",
        birth_date=MINOR if who == "minor" else "2000-01-01",
    )
    (member_of,) = await seed(member=user)
    without = await publish(client, user)
    assert without.status_code == 403
    for community_id in (member_of, str(uuid4())):
        r = await publish(client, user, community_id=community_id)
        assert (r.status_code, r.json()) == (403, without.json())
    assert await count_posts() == 0


# --- audiencia e selo -----------------------------------------------------------------------


@pytest.mark.parametrize("change", ["leave", "banned", "deleted"])
@pytest.mark.parametrize("visibility", ["public", "followers"])
async def test_audience_does_not_depend_on_the_community(client, change, visibility):
    """Seguidora le, membro que nao segue so le o publico; nada muda com a comunidade."""
    ana = await make_user(client, "ana", "public")
    fan = await make_user(client, "bia")
    member = await make_user(client, "caio")
    await follow(client, fan, "ana")
    (community_id,) = await seed(member=ana)
    await set_member(community_id, member)
    r = await publish(client, ana, community_id=community_id, visibility=visibility)
    post_id = r.json()["id"]

    async def statuses():
        return [(await get_post(client, who, post_id)).status_code for who in (ana, fan, member)]

    before = await statuses()
    assert before == [200, 200, 200 if visibility == "public" else 404]
    if change == "leave":
        r = await client.delete(f"/communities/{community_id}/membership", headers=auth(ana))
        assert r.status_code < 300, r.text
    elif change == "banned":
        await set_member(community_id, ana, status="banned")
    else:
        await set_community(community_id, deleted_at=func.now())
    assert await statuses() == before


async def test_deleting_the_community_removes_the_badge_and_keeps_the_post(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    community = await created(client, ana)
    post_id = (await publish(client, ana, community_id=community["id"])).json()["id"]
    await client.post(f"/communities/{community['id']}/join", headers=auth(bia))
    assert await ids(client, bia, "following") == [post_id]
    r = await client.delete(f"/communities/{community['id']}", headers=auth(ana))
    assert r.status_code < 300, r.text
    for who in (ana, bia):
        r = await get_post(client, who, post_id)
        assert r.status_code == 200 and r.json().get("community") is None
    # Sem comunidade nao ha atalho: a Bia nao segue a Ana.
    assert await ids(client, bia, "following") == []
    assert await ids(client, bia, "for_you") == [post_id]


async def test_private_community_never_leaks_through_the_badge(client):
    """A API nao grava este dado; o selo e os feeds filtram mesmo assim."""
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    (community_id,) = await seed(visibility="private", name="Grupo secreto", member=ana)
    await set_member(community_id, bia)
    post_id = await one_post(ana["id"], **hours_ago(1), community_id=UUID(community_id))
    for who in (ana, bia):
        r = await get_post(client, who, post_id)
        assert r.status_code == 200 and r.json().get("community") is None
        assert "Grupo secreto" not in r.text
    r = await get_feed(client, bia, "for_you")
    assert len(r.json()["items"]) == 1 and "Grupo secreto" not in r.text
    assert await ids(client, bia, "following") == []


# --- seguindo -------------------------------------------------------------------------------


async def test_following_includes_posts_of_my_communities(client):
    ana = await make_user(client, "ana", "public")
    member = await make_user(client, "bia")
    stranger = await make_user(client, "caio")
    (community_id, other_id) = await seed(2)
    await set_member(community_id, member)
    post_id = await one_post(ana["id"], **hours_ago(1), community_id=UUID(community_id))
    await one_post(ana["id"], **hours_ago(2), community_id=UUID(other_id))
    await one_post(ana["id"], **hours_ago(3))
    assert await ids(client, member, "following") == [post_id]
    assert await ids(client, stranger, "following") == []


async def test_following_does_not_repeat_a_post_that_matches_twice(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    await follow(client, bia, "ana")
    (community_id,) = await seed(member=bia)
    post_id = await one_post(ana["id"], **hours_ago(1), community_id=UUID(community_id))
    assert await ids(client, bia, "following") == [post_id]


# 1, 7 e 25: a janela nao enche a pagina e vale a busca fonte a fonte; 45 e 1000: basta a janela.
@pytest.mark.parametrize("window", [1, 7, 25, 45, 1000])
async def test_following_gives_the_same_pages_whatever_the_window(client, monkeypatch, window):
    monkeypatch.setattr(feed, "FOLLOWING_WINDOW", window)
    eva = await make_user(client, "eva", "public")
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    caio = await make_user(client, "caio", "public")
    await follow(client, eva, "ana")
    (community_id,) = await seed(member=eva)
    labelled = {"community_id": UUID(community_id)}
    # Proprios, de seguido, da comunidade, pelos dois lados e de fora, em blocos de 6 com o mesmo
    # instante: o corte da pagina (20) cai no meio de um empate.
    sources = [(eva, {}), (ana, {}), (bia, labelled), (ana, labelled), (caio, {})]
    wanted = []
    for i in range(45):
        author, extra = sources[i % 5]
        age = timedelta(hours=1 + i // 6)
        post_id = await one_post(author["id"], age=age, **extra)
        if author is not caio:
            wanted.append((-age, UUID(post_id)))
    expected = [str(post_id) for _, post_id in sorted(wanted, reverse=True)]
    # Recentes que nao podem aparecer por nenhum dos dois caminhos: oculto, so para seguidores de
    # quem nao segue, e de autor banido da comunidade.
    recent = timedelta(minutes=1)
    await one_post(ana["id"], age=recent, hidden_at=datetime.now(UTC))
    await one_post(bia["id"], age=recent, visibility="followers", **labelled)
    await set_member(community_id, caio, status="banned")
    await one_post(caio["id"], age=recent, **labelled)

    seen, cursor = [], None
    while True:
        params = {"cursor": cursor} if cursor else {}
        body = (await get_feed(client, eva, "following", **params)).json()
        seen += [p["id"] for p in body["items"]]
        cursor = body["next_cursor"]
        if cursor is None:
            break
    assert seen == expected


@pytest.mark.parametrize("status", ["pending", "banned"])
async def test_following_needs_an_active_membership(client, status):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    (community_id,) = await seed()
    await set_member(community_id, bia, status=status, role="admin")
    await one_post(ana["id"], **hours_ago(1), community_id=UUID(community_id))
    assert await ids(client, bia, "following") == []


async def test_community_does_not_open_what_visibility_hides(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    (community_id,) = await seed(member=bia)
    label = {"community_id": UUID(community_id)}
    visible = await one_post(ana["id"], **hours_ago(1), **label)
    only_followers = await one_post(ana["id"], **hours_ago(2), visibility="followers", **label)
    await set_post(await one_post(ana["id"], **hours_ago(3), **label), hidden_at=func.now())
    await set_post(await one_post(ana["id"], **hours_ago(4), **label), deleted_at=func.now())
    assert await ids(client, bia, "following") == [visible]
    assert (await get_post(client, bia, only_followers)).status_code == 404
    # Perfil privado: nem no feed nem pelo id, mesmo sendo as duas membros.
    await set_member(community_id, ana)
    await set_user(ana, profile_visibility="private")
    assert await ids(client, bia, "following") == []
    assert await ids(client, bia, "for_you") == []
    assert (await get_post(client, bia, visible)).status_code == 404


async def test_ban_takes_the_posts_out_of_the_community_and_unban_restores(client):
    """Banir tira o selo, o ramo do feed e o bonus. Quem podia ler o post continua podendo."""
    admin = await make_user(client, "admin")
    spammer = await make_user(client, "spammer", "public")
    ana = await make_user(client, "ana", "public")
    member = await make_user(client, "bia")
    follower = await make_user(client, "caio")
    await follow(client, follower, "spammer")
    community = await created(client, admin)
    other = await created(client, admin, name="Outra")
    for who in (spammer, ana, member, follower):
        await set_member(community["id"], who)
    await set_member(other["id"], spammer)
    await set_member(other["id"], member)
    label = {"community_id": UUID(community["id"])}
    spam = await one_post(spammer["id"], **hours_ago(3), **label)
    good = await one_post(ana["id"], **hours_ago(4), **label)
    plain = await one_post(ana["id"], **hours_ago(2))
    elsewhere = await one_post(spammer["id"], **hours_ago(5), community_id=UUID(other["id"]))

    async def badge(who, post_id):
        r = await get_post(client, who, post_id)
        assert r.status_code == 200, r.text  # a audiencia nunca muda
        return (r.json().get("community") or {}).get("id")

    async def assert_in_community():
        assert await ids(client, member, "following") == [spam, good, elsewhere]
        assert await ids(client, member, "for_you") == [spam, good, elsewhere, plain]
        assert await badge(member, spam) == community["id"]

    await assert_in_community()
    path = f"/communities/{community['id']}/bans/{spammer['id']}"
    assert (await client.put(path, headers=auth(admin))).status_code == 200

    assert await ids(client, member, "following") == [good, elsewhere]  # so naquela comunidade
    assert await ids(client, member, "for_you") == [good, elsewhere, plain, spam]
    assert await ids(client, follower, "following") == [spam, good, elsewhere]
    for who in (member, follower, admin, spammer):
        assert await badge(who, spam) is None
        assert await badge(who, elsewhere) == other["id"]
        assert await badge(who, good) == community["id"]

    assert (await client.delete(path, headers=auth(admin))).status_code == 200
    await assert_in_community()


@pytest.mark.parametrize("blocker", ["viewer", "author"])
async def test_blocked_author_stays_out_of_the_community_feed(client, blocker):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    (community_id,) = await seed(member=bia)
    await set_member(community_id, ana)
    await one_post(ana["id"], **hours_ago(1), community_id=UUID(community_id))
    assert len(await ids(client, bia, "following")) == 1
    who, target = (bia, ana) if blocker == "viewer" else (ana, bia)
    await client.put(f"/blocks/{target['id']}", headers=auth(who))
    assert await ids(client, bia, "following") == []


async def test_old_membership_of_a_restricted_minor_does_not_count(client):
    """`PATCH /me` tira o menor das publicas; um vinculo que sobrasse nao vale."""
    ana = await make_user(client, "ana", "public")
    davi = await make_user(client, "davi", birth_date=MINOR)
    (community_id,) = await seed(member=davi)
    await one_post(ana["id"], **hours_ago(1), community_id=UUID(community_id))
    assert await ids(client, davi, "following") == []


async def test_member_who_lost_the_username_still_follows_the_community(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, None)
    (community_id,) = await seed(member=bia)
    post_id = await one_post(ana["id"], **hours_ago(1), community_id=UUID(community_id))
    assert await ids(client, bia, "following") == [post_id]


async def test_following_cursor_with_community_posts(client):
    ana = await make_user(client, "ana", "public")
    caio = await make_user(client, "caio", "public")
    bia = await make_user(client, "bia")
    await follow(client, bia, "ana")
    (community_id,) = await seed(member=bia)
    expected = []
    for i in range(25):  # alterna seguida e comunidade
        extra = {"community_id": UUID(community_id)} if i % 2 else {}
        author = caio if i % 2 else ana
        expected.append(await one_post(author["id"], **hours_ago(1 + i), **extra))
    first = (await get_feed(client, bia, "following")).json()
    second = (await get_feed(client, bia, "following", cursor=first["next_cursor"])).json()
    assert [p["id"] for p in first["items"]] == expected[:20]
    assert [p["id"] for p in second["items"]] == expected[20:]
    assert second["next_cursor"] is None


# --- para voce ------------------------------------------------------------------------------


def candidate(**values) -> FeedCandidate:
    base = {
        "id": uuid4(),
        "created_at": datetime(2026, 12, 20, tzinfo=UTC),
        "age_hours": 48.0,
        "subject_match": False,
        "author_followed": False,
        "supports": 0,
        "comments": 0,
    }
    return FeedCandidate(**{**base, **values})


def test_rank_adds_3_for_community_member():
    plain, mine = candidate(), candidate(community_member=True)
    assert plain.community_member is False
    assert mine.score == plain.score + 3
    assert rank([plain, mine]) == [mine, plain]
    # Vale 3, nem mais nem menos: entre 2,5 e 3,5 pontos de engajamento.
    below, above = candidate(supports=5), candidate(supports=7)
    assert rank([below, mine, above]) == [above, mine, below]


def test_rank_community_adds_to_the_other_bonuses():
    both = candidate(community_member=True, author_followed=True, subject_match=True)
    assert both.score == candidate().score + 3 + 3 + 5


async def test_for_you_prefers_posts_of_my_communities(client):
    ana = await make_user(client, "ana", "public")
    member = await make_user(client, "bia")
    stranger = await make_user(client, "caio")
    (community_id,) = await seed(member=member)
    label = {"community_id": UUID(community_id)}
    mine = await one_post(ana["id"], **hours_ago(2), **label)
    other = await one_post(ana["id"], **hours_ago(1))
    assert await ids(client, member, "for_you") == [mine, other]
    assert await ids(client, stranger, "for_you") == [other, mine]
    await set_member(community_id, member, status="banned")
    assert await ids(client, member, "for_you") == [other, mine]


async def test_for_you_subject_still_beats_community(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    subject_id = await make_subject("Fisica")
    await enroll(bia["id"], subject_id)
    (community_id,) = await seed(member=bia)
    labelled = await one_post(ana["id"], **hours_ago(1), community_id=UUID(community_id))
    subject = await one_post(ana["id"], **hours_ago(1), subject_id=UUID(subject_id))
    assert await ids(client, bia, "for_you") == [subject, labelled]


@pytest.mark.parametrize("tab", ["following", "for_you"])
async def test_feed_with_communities_has_no_n_plus_one(client, tab):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")

    async def measure(expected: int) -> int:
        # Cada post em uma comunidade diferente: uma consulta por selo apareceria aqui.
        async with SessionLocal() as s:
            posts = list(
                await s.scalars(select(Post).where(Post.community_id.is_(None)).order_by(Post.id))
            )
            for post, community_id in zip(posts, await seed(len(posts), member=bia), strict=True):
                post.community_id = UUID(community_id)
            await s.commit()
        total, r = await count_queries(get_feed(client, bia, tab))
        assert r.status_code == 200, r.text
        items = r.json()["items"]
        assert len(items) == expected
        assert len({p["community"]["id"] for p in items}) == expected
        return total

    await seed_rich_posts(ana["id"], 5, bia["id"])
    with_5 = await measure(5)
    await seed_rich_posts(ana["id"], 15, bia["id"], offset=5)
    assert await measure(20) == with_5


# --- busca ----------------------------------------------------------------------------------


@pytest.fixture
async def ana(client):
    """Quem busca comunidades precisa participar da rede (a `ana` do conftest nao participa)."""
    return await make_user(client, "ana")


async def names(client, who, q) -> list[str]:
    body = await found(client, who, q, type="communities")
    return [c["name"] for c in body["communities"]]


async def test_search_communities_shape_and_active_member_count(client):
    ana = await make_user(client, "ana")
    (community_id,) = await seed(name="Função e Gráficos", category="vestibular", member=ana)
    fans = await make_fans(4)
    await add_rows(
        CommunityMember,
        [
            {
                "community_id": UUID(community_id),
                "user_id": fan,
                "role": "member",
                "status": status,
            }
            for fan, status in zip(fans, ["active", "active", "pending", "banned"], strict=True)
        ],
    )
    body = await found(client, ana, "funcao", type="communities")
    assert body == {
        "users": [],
        "posts": [],
        "subjects": [],
        "topics": [],
        "questions": [],
        "communities": [
            {
                "id": community_id,
                "name": "Função e Gráficos",
                "category": "vestibular",
                "member_count": 3,
            }
        ],
    }
    assert await names(client, ana, "GRÁFICOS") == ["Função e Gráficos"]


async def test_search_communities_empty_is_an_empty_list(client, ana):
    assert (await found(client, ana, "zzzz", type="communities"))["communities"] == []


@pytest.mark.parametrize("kind", ["all", "users", "posts", "subjects", "topics", "questions"])
async def test_other_search_types_do_not_change(client, ana, kind):
    await seed(name="Funcao")
    assert "communities" not in await found(client, ana, "funcao", type=kind)


async def test_search_hides_the_community_from_who_was_banned(client):
    ana = await make_user(client, "ana")
    stranger = await make_user(client, "bia")
    banned = await make_user(client, "caio")
    asked = await make_user(client, "davi")
    (community_id,) = await seed(name="Turma aberta", member=ana)
    await set_member(community_id, banned, status="banned", role="admin")
    await set_member(community_id, asked, status="pending")
    assert await names(client, banned, "turma") == []
    for who in (ana, stranger, asked):
        assert await names(client, who, "turma") == ["Turma aberta"]


async def test_search_ignores_private_and_deleted_even_for_members(client):
    ana = await make_user(client, "ana")
    await seed(name="Turma secreta", visibility="private", member=ana)
    await seed(name="Turma apagada", member=ana, deleted_at=datetime(2026, 12, 2, tzinfo=UTC))
    await seed(name="Turma aberta")
    assert await names(client, ana, "turma") == ["Turma aberta"]


async def test_search_matches_the_name_only(client, ana):
    await seed(name="Turma B", description="aulas de funcao", search_text="turma b aulas de funcao")
    assert await names(client, ana, "funcao") == []


@pytest.mark.parametrize(
    ("q", "expected"),
    [
        ("%%", []),
        ("__", []),
        ("a_", []),
        ("%a", []),
        ("0% b", ["100% Brasil"]),
        ("ke_x", ["snake_x"]),
        ("a\\b", ["a\\b"]),
    ],
)
async def test_search_wildcards_are_plain_text(client, ana, q, expected):
    for name in ("abcdef", "100% Brasil", "100 Brasil", "snake_x", "snakeyx", "a\\b"):
        await seed(name=name)
    assert await names(client, ana, q) == expected


async def test_search_communities_order_and_limit(client, ana):
    await seed(name="Nova turma")
    await seed(name="Turma B")
    await seed(name="Túrma A")
    assert await names(client, ana, "turma") == ["Túrma A", "Turma B", "Nova turma"]
    same = await seed(12, name="Turma A")
    body = await found(client, ana, "turma a", type="communities")
    got = [c["id"] for c in body["communities"]]
    assert len(got) == 10
    assert got == sorted(got) and len(set(got) & set(same)) >= 9  # empate de nome: pelo id


@pytest.mark.parametrize("who", ["minor", "no_birth_date", "no_username"])
async def test_search_communities_is_empty_for_who_does_not_participate(client, who):
    """Como em `scope=discover`: o menor restrito nunca descobre uma comunidade publica."""
    viewer = await make_user(
        client,
        None if who == "no_username" else "davi",
        birth_date={"minor": MINOR, "no_birth_date": None, "no_username": ADULT}[who],
    )
    (community_id,) = await seed(name="Turma aberta")
    existing = await search(client, viewer, "turma", type="communities")
    missing = await search(client, viewer, "zzzz", type="communities")
    # Sem oraculo: a comunidade que existe responde igual a uma busca sem resultado.
    assert existing.status_code == missing.status_code == 200
    assert existing.json() == missing.json()
    assert existing.json()["communities"] == []
    # Nem o vinculo ativo que sobrou muda a resposta.
    await set_member(community_id, viewer)
    assert await names(client, viewer, "turma") == []


async def test_search_communities_works_for_an_adult_who_participates(client, ana):
    await seed(name="Turma aberta")
    assert await names(client, ana, "turma") == ["Turma aberta"]


async def test_search_communities_shares_the_search_limit(client, ana):
    kinds = ["communities", "users"] * 15
    codes = [(await search(client, ana, "ab", type=k)).status_code for k in kinds]
    assert codes == [200] * 30
    assert (await search(client, ana, "ab", type="communities")).status_code == 429


async def test_search_communities_does_not_query_per_hit(client, ana):
    await seed(name="Turma")
    one, _ = await count_queries(names(client, ana, "turma"))
    await seed(9, name="Turma")
    ten, hits = await count_queries(names(client, ana, "turma"))
    assert len(hits) == 10 and ten == one
