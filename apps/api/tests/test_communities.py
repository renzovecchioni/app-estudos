"""Comunidades: criar, ler, listar (minhas e descobrir), editar e apagar."""

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.db import SessionLocal
from estudos.main import create_app
from estudos.modules.communities.models import (
    Channel,
    ChannelMember,
    Community,
    CommunityMember,
    Message,
    MessageAttachment,
)
from estudos.modules.users.models import User
from tests.community_routes import COMMUNITY_ROUTES, route_id
from tests.conftest import auth
from tests.queries import count_queries
from tests.test_follows import MINOR, make_user
from tests.test_posts_create import publish, upload

NOT_FOUND = {"detail": "Comunidade nao encontrada"}
WHEN = datetime(2026, 12, 1, tzinfo=UTC)
OUT_FIELDS = {
    "id", "name", "description", "category", "visibility", "join_policy", "image_file_id",
    "member_count", "my_role", "my_status",
}  # fmt: skip


async def create(client, who, **fields):
    body = {"name": "Turma de Fisica", "category": "enem", "visibility": "public"}
    body.update(fields)
    if body["visibility"] == "public":
        body.setdefault("join_policy", "open")
    return await client.post("/communities", json=body, headers=auth(who))


async def created(client, who, **fields) -> dict:
    r = await create(client, who, **fields)
    assert r.status_code == 200, r.text
    return r.json()


async def seed(n: int = 1, *, owner: dict | None = None, member: dict | None = None, **fields):
    """Grava comunidades direto no banco (sem gastar o limite de criacao). Devolve os ids."""
    values = {
        "name": "Semente",
        "category": "enem",
        "visibility": "public",
        "join_policy": "open",
        "search_text": "semente",
        "created_by": UUID(owner["id"]) if owner else None,
        **fields,
    }
    if values["visibility"] == "private":
        values["join_policy"] = "invite"
    rows = [{"id": uuid4(), "created_at": WHEN + timedelta(minutes=i), **values} for i in range(n)]
    async with SessionLocal() as s:
        await s.execute(insert(Community), rows)
        if member:
            await s.execute(
                insert(CommunityMember),
                [
                    {
                        "community_id": r["id"],
                        "user_id": UUID(member["id"]),
                        "role": "member",
                        "status": "active",
                    }
                    for r in rows
                ],
            )
        await s.commit()
    return [str(r["id"]) for r in rows]


async def set_member(community_id: str, who: dict, status="active", role="member") -> None:
    async with SessionLocal() as s:
        await s.merge(
            CommunityMember(
                community_id=UUID(community_id), user_id=UUID(who["id"]), role=role, status=status
            )
        )
        await s.commit()


async def seed_message(client, author, community_id) -> tuple[UUID, str]:
    """Mensagem com anexo no canal `Geral`, gravada direto no banco: (id, arquivo)."""
    file_id = await upload(client, author)
    async with SessionLocal() as s:
        channel_id = await s.scalar(
            select(Channel.id).where(Channel.community_id == UUID(community_id))
        )
        message = Message(channel_id=channel_id, author_id=UUID(author["id"]), body="oi")
        s.add(message)
        await s.flush()
        s.add(MessageAttachment(message_id=message.id, position=0, file_id=UUID(file_id)))
        await s.commit()
    return message.id, file_id


async def detail(client, who, community_id):
    return await client.get(f"/communities/{community_id}", headers=auth(who))


async def discover(client, who, **params) -> dict:
    r = await client.get("/communities", params={"scope": "discover", **params}, headers=auth(who))
    assert r.status_code == 200, r.text
    return r.json()


async def mine(client, who) -> dict:
    r = await client.get("/communities", headers=auth(who))
    assert r.status_code == 200, r.text
    return r.json()


def ids(items: list[dict]) -> list[str]:
    return [i["id"] for i in items]


@pytest.fixture
def slow_commit(monkeypatch):
    """Alarga a janela entre contar/checar e gravar: sem a trava, a corrida acontece sempre."""
    original = AsyncSession.commit

    async def commit(self):
        await asyncio.sleep(0.15)
        await original(self)

    monkeypatch.setattr(AsyncSession, "commit", commit)


# --- criar ------------------------------------------------------------------------------------


@pytest.mark.parametrize("policy", ["open", "approval"])
async def test_create_public(client, policy):
    ana = await make_user(client, "ana")
    c = await created(client, ana, name="  Física  ", description="  Só ENEM ", join_policy=policy)
    assert set(c) == OUT_FIELDS
    assert (c["name"], c["description"], c["category"]) == ("Física", "Só ENEM", "enem")
    assert (c["visibility"], c["join_policy"], c["image_file_id"]) == ("public", policy, None)
    assert (c["member_count"], c["my_role"], c["my_status"]) == (1, "admin", "active")
    async with SessionLocal() as s:
        members = (await s.scalars(select(CommunityMember))).all()
        assert [(str(m.user_id), m.role, m.status) for m in members] == [
            (ana["id"], "admin", "active")
        ]
        channels = (await s.scalars(select(Channel))).all()
        assert [(x.name, x.name_key, x.visibility) for x in channels] == [
            ("Geral", "geral", "public")
        ]
        row = await s.get(Community, UUID(c["id"]))
        assert row.search_text == "fisica so enem" and str(row.created_by) == ana["id"]
    d = (await detail(client, ana, c["id"])).json()
    assert [(x["name"], x["visibility"]) for x in d.pop("channels")] == [("Geral", "public")]
    assert d == c


async def test_create_private_forces_invite(client):
    ana = await make_user(client, "ana")
    assert (await created(client, ana, visibility="private"))["join_policy"] == "invite"
    c = await created(client, ana, visibility="private", join_policy="invite")
    assert c["join_policy"] == "invite"
    for policy in ("open", "approval"):
        r = await create(client, ana, visibility="private", join_policy=policy)
        assert r.status_code == 422


@pytest.mark.parametrize(
    "fields",
    [
        {"name": "ab"},
        {"name": " ab "},
        {"name": "x" * 61},
        {"name": "abc\x00"},
        {"name": "ab\ncd"},
        {"name": "ab\x1b[31mcd"},
        {"category": "culinaria"},
        {"description": "x" * 501},
        {"description": "a\x00b"},
        {"visibility": "secret"},
        {"join_policy": "invite"},
        {"join_policy": None},
        {"created_by": str(uuid4())},
    ],
)
async def test_create_invalid_is_422(client, fields):
    ana = await make_user(client, "ana")
    assert (await create(client, ana, **fields)).status_code == 422
    async with SessionLocal() as s:
        assert await s.scalar(select(func.count()).select_from(Community)) == 0


async def test_name_and_description_limits_are_inclusive(client):
    ana = await make_user(client, "ana")
    await created(client, ana, name="abc", description="x" * 500)
    # `search_text` cabe na coluna mesmo quando a normalizacao aumenta o texto (ligadura).
    c = await created(client, ana, name="x" * 60, description="\ufdfa" * 500)
    async with SessionLocal() as s:
        assert len((await s.get(Community, UUID(c["id"]))).search_text) == 200


async def test_html_comes_back_as_text(client):
    ana = await make_user(client, "ana")
    html = "<script>alert(1)</script>"
    c = await created(client, ana, name=html, description=f"<b>oi</b>\n{html}")
    d = (await detail(client, ana, c["id"])).json()
    assert (d["name"], d["description"]) == (html, f"<b>oi</b>\n{html}")


async def test_minor_creates_only_private_and_without_image(client):
    leo = await make_user(client, "leo", birth_date=MINOR)
    img = await upload(client, leo)
    c = await created(client, leo, visibility="private")
    assert (await detail(client, leo, c["id"])).status_code == 200
    assert (await create(client, leo)).status_code == 403
    r = await create(client, leo, visibility="private", image_file_id=img)
    assert r.status_code == 403
    r = await client.patch(
        f"/communities/{c['id']}", json={"image_file_id": img}, headers=auth(leo)
    )
    assert r.status_code == 403


async def test_without_username_creates_only_private(client):
    bia = await make_user(client, None)
    assert (await create(client, bia)).status_code == 403
    c = await created(client, bia, visibility="private", image_file_id=await upload(client, bia))
    assert c["my_role"] == "admin" and c["image_file_id"]


async def test_eleventh_owned_is_409_and_deleting_frees_a_slot(client):
    ana = await make_user(client, "ana")
    owned = await seed(10, owner=ana, member=ana)
    await seed(3, owner=ana, deleted_at=WHEN)  # apagadas nao contam
    assert (await create(client, ana)).status_code == 409
    await set_member(owned[0], ana, role="admin")
    r = await client.delete(f"/communities/{owned[0]}", headers=auth(ana))
    assert r.status_code == 204
    await created(client, ana)


async def test_concurrent_creations_respect_owned_limit(client, slow_commit):
    ana = await make_user(client, "ana")
    await seed(9, owner=ana)
    results = await asyncio.gather(*[create(client, ana, name=f"Turma {i}") for i in range(3)])
    assert sorted(r.status_code for r in results) == [200, 409, 409], [r.text for r in results]
    async with SessionLocal() as s:
        query = select(func.count()).where(Community.created_by == UUID(ana["id"]))
        assert await s.scalar(query) == 10


async def test_membership_limit(client):
    ana = await make_user(client, "ana")
    joined = await seed(50, member=ana)
    await seed(2, member=ana, deleted_at=WHEN)
    assert (await create(client, ana)).status_code == 409
    await set_member(joined[0], ana, status="pending")  # pedido nao e participacao
    await created(client, ana)


async def test_rate_limit_is_five_per_minute(client):
    ana = await make_user(client, "ana")
    for _ in range(5):
        await created(client, ana)
    r = await create(client, ana)
    assert r.status_code == 429 and "Retry-After" in r.headers


async def test_requires_login(client):
    cid = uuid4()
    assert (await client.post("/communities", json={})).status_code == 401
    assert (await client.get("/communities")).status_code == 401
    assert (await client.get(f"/communities/{cid}")).status_code == 401
    assert (await client.patch(f"/communities/{cid}", json={})).status_code == 401
    assert (await client.delete(f"/communities/{cid}")).status_code == 401


# --- imagem -----------------------------------------------------------------------------------


async def test_image_must_be_own_unused_image(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    c = await created(client, ana)
    pdf = await upload(client, ana, b"%PDF-1.4\n%%EOF", "a.pdf", "application/pdf")
    used = await upload(client, ana)
    assert (await publish(client, ana, attachment_file_ids=[used])).status_code == 201
    cases = [(await upload(client, bia), 404), (str(uuid4()), 404), (pdf, 422), (used, 409)]
    for file_id, expected in cases:
        r = await create(client, ana, image_file_id=file_id)
        # So 5 criacoes por minuto: 1 + 4 casos.
        assert r.status_code == expected, r.text
        r = await client.patch(
            f"/communities/{c['id']}", json={"image_file_id": file_id}, headers=auth(ana)
        )
        assert r.status_code == expected, r.text
    assert (await detail(client, ana, c["id"])).json()["image_file_id"] is None


async def test_image_counts_as_in_use_until_replaced(client):
    ana = await make_user(client, "ana", "public")
    img = await upload(client, ana)
    c = await created(client, ana, image_file_id=img)
    assert c["image_file_id"] == img
    assert (await create(client, ana, image_file_id=img)).status_code == 409
    assert (await publish(client, ana, attachment_file_ids=[img])).status_code == 409
    r = await client.put("/me/avatar", json={"file_id": img}, headers=auth(ana))
    assert r.status_code == 409
    assert (await client.delete(f"/files/{img}", headers=auth(ana))).status_code == 409

    async def patch(file_id):
        return await client.patch(
            f"/communities/{c['id']}", json={"image_file_id": file_id}, headers=auth(ana)
        )

    assert (await patch(img)).status_code == 200  # repetir a atual nao e conflito
    new = await upload(client, ana)
    assert (await patch(new)).json()["image_file_id"] == new
    assert (await client.delete(f"/files/{img}", headers=auth(ana))).status_code == 204
    assert (await patch(None)).json()["image_file_id"] is None
    assert (await client.delete(f"/files/{new}", headers=auth(ana))).status_code == 204


async def test_another_admin_can_keep_an_image_that_is_not_theirs(client):
    ana, bia = await make_user(client, "ana"), await make_user(client, "bia")
    img = await upload(client, ana)
    c = await created(client, ana, image_file_id=img)
    await set_member(c["id"], bia, role="admin")
    r = await client.patch(
        f"/communities/{c['id']}",
        json={"name": "Novo nome", "image_file_id": img},
        headers=auth(bia),
    )
    assert r.status_code == 200 and r.json()["image_file_id"] == img


async def test_concurrent_creations_with_the_same_image_use_it_once(client, slow_commit):
    ana = await make_user(client, "ana")
    img = await upload(client, ana)
    results = await asyncio.gather(*[create(client, ana, image_file_id=img) for _ in range(3)])
    assert sorted(r.status_code for r in results) == [200, 409, 409], [r.text for r in results]


async def test_image_and_file_deletion_race_has_one_winner(client, slow_commit):
    ana = await make_user(client, "ana")
    img = await upload(client, ana)
    made, gone = await asyncio.gather(
        create(client, ana, image_file_id=img), client.delete(f"/files/{img}", headers=auth(ana))
    )
    assert (made.status_code, gone.status_code) in {(200, 409), (404, 204)}


async def test_image_readable_by_who_sees_the_community(client):
    ana, bia = await make_user(client, "ana"), await make_user(client, "bia")
    leo = await make_user(client, "leo", birth_date=MINOR)
    img = await upload(client, ana)
    public = await created(client, ana, image_file_id=img)
    link = f"/files/{img}/link"
    assert (await client.get(link, headers=auth(bia))).status_code == 200  # previa da publica
    assert (await client.get(link, headers=auth(leo))).status_code == 404
    await set_member(public["id"], bia, status="banned")
    assert (await client.get(link, headers=auth(bia))).status_code == 404

    img2 = await upload(client, ana)
    private = await created(client, ana, visibility="private", image_file_id=img2)
    link = f"/files/{img2}/link"
    assert (await client.get(link, headers=auth(leo))).status_code == 404
    await set_member(private["id"], leo)
    assert (await client.get(link, headers=auth(leo))).status_code == 200


# --- ler --------------------------------------------------------------------------------------


async def test_public_preview_for_non_member(client):
    ana, bia = await make_user(client, "ana"), await make_user(client, "bia")
    c = await created(client, ana)
    r = await detail(client, bia, c["id"])
    assert r.status_code == 200
    d = r.json()
    assert set(d) == OUT_FIELDS | {"channels"}
    assert (d["my_role"], d["my_status"]) == (None, None)
    assert [x["name"] for x in d["channels"]] == ["Geral"]
    assert set(d["channels"][0]) == {"id", "name", "topic", "visibility"}
    assert ana["id"] not in r.text and "ana@example.com" not in r.text


async def test_role_is_hidden_unless_active(client):
    ana, bia = await make_user(client, "ana"), await make_user(client, "bia")
    c = await created(client, ana, join_policy="approval")
    await set_member(c["id"], bia, status="pending", role="admin")
    d = (await detail(client, bia, c["id"])).json()
    assert (d["my_role"], d["my_status"]) == (None, "pending")
    for method, body in (("PATCH", {"name": "Tomada"}), ("DELETE", None)):
        r = await client.request(method, f"/communities/{c['id']}", json=body, headers=auth(bia))
        assert r.status_code == 403


async def test_member_count_ignores_pending_and_banned(client):
    ana = await make_user(client, "ana")
    c = await created(client, ana)
    for i, status in enumerate(("active", "pending", "banned")):
        await set_member(c["id"], await make_user(client, f"user{i}"), status=status)
    assert (await detail(client, ana, c["id"])).json()["member_count"] == 2
    assert (await mine(client, ana))["items"][0]["member_count"] == 2


async def test_detail_lists_only_readable_channels(client):
    ana, bia, caio = [await make_user(client, n) for n in ("ana", "bia", "caio")]
    c = await created(client, ana)
    cid = UUID(c["id"])
    await set_member(c["id"], bia, role="moderator")
    await set_member(c["id"], caio)
    async with SessionLocal() as s:
        secret = Channel(community_id=cid, name="Secreto", name_key="secreto", visibility="private")
        gone = Channel(
            community_id=cid, name="Velho", name_key="velho", visibility="public", deleted_at=WHEN
        )
        s.add_all([secret, gone])
        await s.flush()
        s.add(ChannelMember(channel_id=secret.id, user_id=UUID(caio["id"])))
        await s.commit()

    async def names(who):
        return [x["name"] for x in (await detail(client, who, c["id"])).json()["channels"]]

    assert await names(ana) == ["Geral", "Secreto"]  # admin
    assert await names(caio) == ["Geral", "Secreto"]  # esta no canal
    assert await names(bia) == ["Geral"]  # moderador fora do canal
    outsider = await make_user(client, "duda")
    assert await names(outsider) == ["Geral"]
    # Ter ficado no canal nao basta: quem deixou de ser membro perde o privado.
    await set_member(c["id"], caio, status="pending")
    assert await names(caio) == ["Geral"]


# --- matriz de rotas --------------------------------------------------------------------------

SCENARIOS = (
    "private_outsider",
    "private_pending",
    "private_banned",
    "private_minor_outsider",
    "public_banned",
    "public_minor",
    "public_minor_member",
    "public_without_username",
    "deleted",
)


def _fill(body: dict | None, **values) -> dict | None:
    if body is None:
        return None
    return {k: v.format(**values) if isinstance(v, str) else v for k, v in body.items()}


@pytest.mark.parametrize("scenario", SCENARIOS)
@pytest.mark.parametrize("route", COMMUNITY_ROUTES, ids=route_id)
async def test_every_community_route_returns_404_when_not_visible(client, route, scenario):
    ana = await make_user(client, "ana")
    viewer = await make_user(
        client,
        None if scenario == "public_without_username" else "bia",
        birth_date=MINOR if "minor" in scenario else "2000-01-01",
    )
    file_id = await upload(client, ana)
    c = await created(
        client,
        ana,
        visibility="private" if scenario.startswith("private") else "public",
        image_file_id=file_id,
    )
    message_id, attachment_id = await seed_message(client, ana, c["id"])
    # Vinculos inativos (e o de menor em publica) com papel de admin: o papel nao pode valer.
    if scenario.endswith("_pending"):
        await set_member(c["id"], viewer, status="pending", role="admin")
    elif scenario.endswith("_banned"):
        await set_member(c["id"], viewer, status="banned", role="admin")
    elif scenario == "public_minor_member":
        await set_member(c["id"], viewer, role="admin")
    elif scenario == "deleted":
        await set_member(c["id"], viewer, role="admin")
        r = await client.delete(f"/communities/{c['id']}", headers=auth(ana))
        assert r.status_code == 204

    method, path, body = route
    real = {
        "community_id": c["id"],
        "file_id": file_id,
        "user_id": ana["id"],
        "message_id": message_id,
        "attachment_id": attachment_id,
        "code": "like",
    }
    fake = {**{key: uuid4() for key in real}, "code": "like"}
    r, missing = [
        await client.request(
            method, path.format(**values), json=_fill(body, **values), headers=auth(viewer)
        )
        for values in (real, fake)
    ]
    assert r.status_code == missing.status_code == 404, r.text
    assert r.json() == missing.json()  # identico a um id que nao existe
    assert r.json()["detail"] != "Not Found"  # a rota existe: o 404 e nosso, nao do roteador
    if "{community_id}" in path:
        assert r.json() == NOT_FOUND


def test_route_matrix_is_complete():
    paths = create_app().openapi()["paths"]
    declared = {
        (method.upper(), path)
        for path, methods in paths.items()
        if "{community_id}" in path
        for method in methods
    }
    listed = {(m, p) for m, p, _ in COMMUNITY_ROUTES if "{community_id}" in p}
    assert declared == listed


# --- minhas e descobrir -----------------------------------------------------------------------


async def test_mine_lists_active_and_pending_apart(client):
    ana, bia = await make_user(client, "ana"), await make_user(client, "bia")
    active = await created(client, bia, visibility="private")
    [asked] = await seed()
    [banned] = await seed()
    [_other] = await seed()
    await seed(member=bia, deleted_at=WHEN)
    await set_member(asked, bia, status="pending")
    await set_member(banned, bia, status="banned")
    page = await mine(client, bia)
    assert ids(page["items"]) == [active["id"]] and page["next_cursor"] is None
    assert ids(page["pending"]) == [asked]
    assert page["pending"][0]["my_status"] == "pending"
    assert await mine(client, ana) == {"items": [], "pending": [], "next_cursor": None}


async def test_mine_hides_public_from_minor(client):
    leo = await make_user(client, "leo", birth_date=MINOR)
    [public] = await seed(member=leo)
    [private] = await seed(member=leo, visibility="private")
    [asked] = await seed()
    await set_member(asked, leo, status="pending")
    page = await mine(client, leo)
    assert ids(page["items"]) == [private] and page["pending"] == []
    assert public not in str(page)


async def test_discover_filters(client):
    ana, bia = await make_user(client, "ana"), await make_user(client, "bia")
    [found] = await seed(owner=ana)
    [asked] = await seed()
    [banned] = await seed()
    await seed(visibility="private")
    await seed(deleted_at=WHEN)
    await seed(member=bia)
    await set_member(asked, bia, status="pending")
    await set_member(banned, bia, status="banned")
    page = await discover(client, bia)
    assert set(ids(page["items"])) == {found, asked}
    assert {i["id"]: i["my_status"] for i in page["items"]} == {found: None, asked: "pending"}
    assert ana["id"] not in str(page)


async def test_discover_is_empty_for_who_does_not_participate(client):
    await seed(2)
    for who in (
        await make_user(client, "leo", birth_date=MINOR),
        await make_user(client, "zoe", birth_date=None),
        await make_user(client, None),
    ):
        assert (await discover(client, who))["items"] == []
        assert (await discover(client, who, q="semente"))["items"] == []


async def test_discover_search_ignores_accents_and_escapes_wildcards(client):
    ana, bia = await make_user(client, "ana"), await make_user(client, "bia")
    fisica = await created(client, ana, name="Física Quântica", description="Relações")
    percent = await created(client, ana, name="100% ENEM")
    under = await created(client, ana, name="grupo_top")

    async def search(q):
        return ids((await discover(client, bia, q=q))["items"])

    assert await search("fisica") == await search("  FÍSICA   quan ") == [fisica["id"]]
    assert await search("relacoes") == [fisica["id"]]
    assert await search("%") == [percent["id"]]
    assert await search("_") == [under["id"]]
    assert await search("f_sica") == await search("f%a") == await search("\\") == []
    assert len(await search("   ")) == 3  # so espacos = sem filtro
    r = await client.get("/communities?scope=discover&q=a%00b", headers=auth(bia))
    assert r.status_code == 422
    r = await client.get("/communities", params={"scope": "all"}, headers=auth(bia))
    assert r.status_code == 422


async def test_discover_paginates_newest_first(client):
    bia = await make_user(client, "bia")
    expected = (await seed(45))[::-1]
    seen, cursor, pages = [], None, 0
    while True:
        page = await discover(client, bia, **({"cursor": cursor} if cursor else {}))
        seen += ids(page["items"])
        pages += 1
        cursor = page["next_cursor"]
        if cursor is None:
            break
    assert seen == expected and pages == 3
    r = await client.get(
        "/communities", params={"scope": "discover", "cursor": "lixo"}, headers=auth(bia)
    )
    assert r.status_code == 422


async def test_lists_have_no_n_plus_one(client):
    bia = await make_user(client, "bia")
    await seed(1)
    await seed(1, member=bia)
    few = [(await count_queries(f(client, bia)))[0] for f in (discover, mine)]
    await seed(15)
    await seed(15, member=bia)
    many = [(await count_queries(f(client, bia)))[0] for f in (discover, mine)]
    assert few == many


# --- editar e apagar --------------------------------------------------------------------------


async def test_patch_by_role(client):
    ana, bia = await make_user(client, "ana"), await make_user(client, "bia")
    c = await created(client, ana, description="Antiga")
    url = f"/communities/{c['id']}"
    body = {"name": "Química", "category": "vestibular", "join_policy": "approval"}
    assert (await client.patch(url, json=body, headers=auth(bia))).status_code == 403
    for role in ("member", "moderator"):
        await set_member(c["id"], bia, role=role)
        assert (await client.patch(url, json=body, headers=auth(bia))).status_code == 403
        assert (await client.delete(url, headers=auth(bia))).status_code == 403
    r = await client.patch(url, json=body, headers=auth(ana))
    assert r.status_code == 200
    d = r.json()
    assert {k: d[k] for k in body} == body and d["description"] == "Antiga"
    assert set(d) == OUT_FIELDS and d["member_count"] == 2
    # A busca acompanha a edicao.
    caio = await make_user(client, "caio")
    assert ids((await discover(client, caio, q="quimica"))["items"]) == [c["id"]]
    assert (await discover(client, caio, q="turma"))["items"] == []
    r = await client.patch(url, json={"description": None}, headers=auth(ana))
    assert r.json()["description"] is None
    assert (await discover(client, caio, q="antiga"))["items"] == []


@pytest.mark.parametrize(
    "body",
    [
        {"visibility": "private"},
        {"visibility": "public"},
        {"join_policy": "invite"},
        {"join_policy": None},
        {"name": "ab"},
        {"name": "x" * 61},
        {"name": None},
        {"category": "outra"},
        {"category": None},
        {"description": "x" * 501},
    ],
)
async def test_patch_invalid_is_422(client, body):
    ana = await make_user(client, "ana")
    c = await created(client, ana)
    r = await client.patch(f"/communities/{c['id']}", json=body, headers=auth(ana))
    assert r.status_code == 422
    after = (await detail(client, ana, c["id"])).json()
    after.pop("channels")
    assert after == c


async def test_private_join_policy_cannot_change(client):
    ana = await make_user(client, "ana")
    c = await created(client, ana, visibility="private")
    for policy in ("open", "approval"):
        r = await client.patch(
            f"/communities/{c['id']}", json={"join_policy": policy}, headers=auth(ana)
        )
        assert r.status_code == 422


async def test_concurrent_edits_keep_search_text_consistent(client, slow_commit):
    ana, bia = await make_user(client, "ana"), await make_user(client, "bia")
    c = await created(client, ana)
    url = f"/communities/{c['id']}"
    results = await asyncio.gather(
        client.patch(url, json={"name": "Biologia"}, headers=auth(ana)),
        client.patch(url, json={"description": "genetica"}, headers=auth(ana)),
    )
    assert [r.status_code for r in results] == [200, 200]
    assert ids((await discover(client, bia, q="biologia genetica"))["items"]) == [c["id"]]


async def test_delete_is_logical_and_hides_from_everyone(client):
    ana, bia = await make_user(client, "ana"), await make_user(client, "bia")
    c = await created(client, ana)
    await set_member(c["id"], bia)
    r = await client.delete(f"/communities/{c['id']}", headers=auth(ana))
    assert r.status_code == 204 and r.content == b""
    for who in (ana, bia):
        r = await detail(client, who, c["id"])
        assert r.status_code == 404 and r.json() == NOT_FOUND
        assert (await mine(client, who))["items"] == []
        assert (await discover(client, who))["items"] == []
    r = await client.delete(f"/communities/{c['id']}", headers=auth(ana))
    assert r.status_code == 404
    async with SessionLocal() as s:
        assert (await s.get(Community, UUID(c["id"]))).deleted_at is not None


async def test_member_who_lost_username_still_sees_public(client):
    ana = await make_user(client, "ana")
    c = await created(client, ana)
    async with SessionLocal() as s:
        await s.execute(update(User).where(User.id == UUID(ana["id"])).values(username=None))
        await s.commit()
    assert (await detail(client, ana, c["id"])).status_code == 200
