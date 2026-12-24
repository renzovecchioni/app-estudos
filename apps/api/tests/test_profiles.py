"""Perfil publico, interesses e foto de perfil (Fase 4, Task 5)."""

from datetime import date

import pytest
from sqlalchemy import select, text, update

from estudos.core.db import SessionLocal
from estudos.core.text import normalize_search
from estudos.modules.files import service as files_service
from estudos.modules.users.models import User
from tests.conftest import auth
from tests.imagens import make_png
from tests.test_follows import ADULT, MINOR, make_user

PDF = b"%PDF-1.4\n%fake body\n"
PNG = make_png()  # imagem valida: o upload recusa assinatura + zeros

PROFILE_KEYS = {
    "id",
    "username",
    "display_name",
    "bio",
    "avatar_file_id",
    "interests",
    "followers_count",
    "following_count",
    "posts_count",
    "relationship",
    "visibility",
}
RELATIONSHIP_KEYS = {"following", "follows_me", "blocked_by_me", "is_self"}
NOT_FOUND = "Perfil nao encontrado"
FILE_NOT_FOUND = "Arquivo nao encontrado"


async def upload(client, who: dict, data: bytes = PNG) -> str:
    name, ctype = ("a.pdf", "application/pdf") if data == PDF else ("a.png", "image/png")
    r = await client.post("/files", files={"file": (name, data, ctype)}, headers=auth(who))
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def set_avatar(client, who: dict, file_id: str | None):
    return await client.put("/me/avatar", json={"file_id": file_id}, headers=auth(who))


async def get_profile(client, viewer: dict, username: str):
    return await client.get(f"/profiles/{username}", headers=auth(viewer))


async def link(client, viewer: dict, file_id: str):
    return await client.get(f"/files/{file_id}/link", headers=auth(viewer))


async def follow(client, who: dict, username: str) -> None:
    r = await client.put(f"/profiles/{username}/follow", headers=auth(who))
    assert r.status_code == 200, r.text


async def accept(client, owner: dict, follower: dict) -> None:
    r = await client.post(f"/follow-requests/{follower['id']}/accept", headers=auth(owner))
    assert r.status_code == 204, r.text


async def with_avatar(client, username: str, visibility: str = "public") -> tuple[dict, str]:
    who = await make_user(client, username, visibility)
    file_id = await upload(client, who)
    assert (await set_avatar(client, who, file_id)).status_code == 200
    return who, file_id


def assert_not_found(r, detail: str = NOT_FOUND) -> None:
    assert r.status_code == 404, r.text
    assert r.json() == {"detail": detail}


# --- perfil publico -------------------------------------------------------------------------


async def test_public_profile_has_exactly_the_allowed_fields(client):
    ana = await make_user(client, "ana")
    await make_user(client, "bia", "public")
    r = await get_profile(client, ana, "bia")
    assert r.status_code == 200, r.text
    assert set(r.json()) == PROFILE_KEYS
    assert set(r.json()["relationship"]) == RELATIONSHIP_KEYS
    assert r.json()["avatar_file_id"] is None

    _, file_id = await with_avatar(client, "cris")
    r = await get_profile(client, ana, "cris")
    assert set(r.json()) == PROFILE_KEYS
    assert set(r.json()["relationship"]) == RELATIONSHIP_KEYS
    assert r.json()["avatar_file_id"] == file_id


async def test_public_profile_content(client):
    ana = await make_user(client, "ana")
    bia = await make_user(client, "bia", "public")
    r = await client.patch(
        "/me",
        json={"display_name": "Bia", "bio": "Estudo", "interests": ["Física"]},
        headers=auth(bia),
    )
    assert r.status_code == 200, r.text
    body = (await get_profile(client, ana, "BIA")).json()
    assert body["id"] == bia["id"]
    assert (body["username"], body["display_name"], body["bio"]) == ("bia", "Bia", "Estudo")
    assert body["interests"] == ["Física"]
    assert body["visibility"] == "public"
    assert body["relationship"] == {
        "following": "none",
        "follows_me": False,
        "blocked_by_me": False,
        "is_self": False,
    }


async def test_public_and_followers_profiles_are_visible(client):
    ana = await make_user(client, "ana")
    await make_user(client, "bia", "public")
    await make_user(client, "cris", "followers")
    assert (await get_profile(client, ana, "bia")).status_code == 200
    r = await get_profile(client, ana, "cris")
    assert r.status_code == 200 and r.json()["visibility"] == "followers"


async def test_private_profile_is_404_for_others_and_200_for_owner(client):
    ana = await make_user(client, "ana")
    bia = await make_user(client, "bia")
    assert_not_found(await get_profile(client, ana, "bia"))
    r = await get_profile(client, bia, "bia")
    assert r.status_code == 200
    assert r.json()["relationship"]["is_self"] is True
    assert r.json()["visibility"] == "private"


async def test_unknown_username_is_404(client):
    ana = await make_user(client, "ana")
    assert_not_found(await get_profile(client, ana, "ninguem"))


async def test_restricted_minor_profile_is_404(client):
    ana = await make_user(client, "ana")
    await make_user(client, "kid", birth_date=MINOR)
    assert_not_found(await get_profile(client, ana, "kid"))
    # Mesmo que o banco tenha um menor com perfil publico (dado antigo), ninguem o ve.
    async with SessionLocal() as s:
        await s.execute(
            update(User).where(User.username == "kid").values(profile_visibility="public")
        )
        await s.commit()
    assert_not_found(await get_profile(client, ana, "kid"))


async def test_minor_sees_own_profile(client):
    kid = await make_user(client, "kid", birth_date=MINOR)
    r = await get_profile(client, kid, "kid")
    assert r.status_code == 200 and r.json()["relationship"]["is_self"] is True


@pytest.mark.parametrize("blocker", ["viewer", "target"])
async def test_block_either_direction_hides_profile(client, blocker):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia", "public")
    a, b = (ana, bia) if blocker == "viewer" else (bia, ana)
    assert (await client.put(f"/blocks/{b['id']}", headers=auth(a))).status_code == 204
    assert_not_found(await get_profile(client, ana, "bia"))
    assert_not_found(await get_profile(client, bia, "ana"))


async def test_relationship_reflects_follow_state(client):
    ana = await make_user(client, "ana", "followers")
    bia = await make_user(client, "bia", "followers")
    await follow(client, ana, "bia")
    rel = (await get_profile(client, ana, "bia")).json()["relationship"]
    assert rel["following"] == "pending" and rel["follows_me"] is False
    await accept(client, bia, ana)
    await follow(client, bia, "ana")
    await accept(client, ana, bia)
    rel = (await get_profile(client, ana, "bia")).json()["relationship"]
    assert rel == {
        "following": "accepted",
        "follows_me": True,
        "blocked_by_me": False,
        "is_self": False,
    }


async def test_counts_only_accepted_followers(client):
    bia = await make_user(client, "bia", "followers")
    ana = await make_user(client, "ana", "public")
    cris = await make_user(client, "cris", "public")
    await follow(client, ana, "bia")
    await accept(client, bia, ana)
    await follow(client, cris, "bia")  # pendente: nao conta
    await follow(client, bia, "ana")  # publico: aceito na hora
    body = (await get_profile(client, ana, "bia")).json()
    assert (body["followers_count"], body["following_count"]) == (1, 1)
    owner = (await get_profile(client, bia, "bia")).json()
    assert (owner["followers_count"], owner["following_count"]) == (1, 1)


async def test_counts_match_the_lists(client):
    """Contadores usam o mesmo filtro das listas: sem bloqueados, privados nem nao participantes."""
    bia = await make_user(client, "bia", "public")
    viewer = await make_user(client, "viewer", "public")
    shy = await make_user(client, "shy", "public")
    blocked = await make_user(client, "blocked", "public")
    grown = await make_user(client, "grown", "public")
    for who in (viewer, shy, blocked, grown):
        await follow(client, who, "bia")
    # `shy` fica privada, `grown` deixa de participar (data apagada), `viewer` bloqueia `blocked`.
    assert (
        await client.patch("/me", json={"profile_visibility": "private"}, headers=auth(shy))
    ).status_code == 200
    assert (
        await client.patch("/me", json={"birth_date": None}, headers=auth(grown))
    ).status_code == 200
    assert (await client.put(f"/blocks/{blocked['id']}", headers=auth(viewer))).status_code == 204

    for who in (viewer, bia):
        profile = (await get_profile(client, who, "bia")).json()
        listed = (await client.get("/profiles/bia/followers", headers=auth(who))).json()["items"]
        assert profile["followers_count"] == len(listed)
    assert (await get_profile(client, viewer, "bia")).json()["followers_count"] == 1  # so viewer
    assert (await get_profile(client, bia, "bia")).json()["followers_count"] == 3  # + shy, blocked


async def counts(client, viewer: dict, username: str) -> tuple[int, int]:
    body = (await get_profile(client, viewer, username)).json()
    return body["followers_count"], body["following_count"]


@pytest.mark.parametrize("viewer_kind", ["stranger", "pending"])
async def test_counts_do_not_reveal_links_to_who_cannot_see_the_lists(client, viewer_kind):
    """Quem nao ve as listas nao pode descobrir vinculos bloqueando e relendo o contador."""
    t = await make_user(client, "tee", "followers")
    viewer = await make_user(client, "viewer", "public")
    fan = await make_user(client, "fan", "public")  # segue `tt`
    idol = await make_user(client, "idol", "public")  # `tt` segue
    await follow(client, fan, "tee")
    await accept(client, t, fan)
    await follow(client, t, "idol")
    if viewer_kind == "pending":
        await follow(client, viewer, "tee")  # pedido pendente: ainda nao ve as listas
    assert (await client.get("/profiles/tee/followers", headers=auth(viewer))).status_code == 404
    before = await counts(client, viewer, "tee")
    assert before == (1, 1)
    for other in (fan, idol):
        r = await client.put(f"/blocks/{other['id']}", headers=auth(viewer))
        assert r.status_code == 204
    assert await counts(client, viewer, "tee") == before
    # Quem e bloqueado PELO alvo do contador tambem nao muda nada para o visitante.
    assert (await client.put(f"/blocks/{viewer['id']}", headers=auth(idol))).status_code == 204
    assert await counts(client, viewer, "tee") == before


async def test_accepted_follower_counts_match_lists_after_block(client):
    t = await make_user(client, "tee", "followers")
    viewer = await make_user(client, "viewer", "public")
    fan = await make_user(client, "fan", "public")
    idol = await make_user(client, "idol", "public")
    for who in (viewer, fan):
        await follow(client, who, "tee")
        await accept(client, t, who)
    await follow(client, t, "idol")
    assert await counts(client, viewer, "tee") == (2, 1)
    for other in (fan, idol):
        assert (await client.put(f"/blocks/{other['id']}", headers=auth(viewer))).status_code == 204
    followers = (await client.get("/profiles/tee/followers", headers=auth(viewer))).json()
    following = (await client.get("/profiles/tee/following", headers=auth(viewer))).json()
    assert await counts(client, viewer, "tee") == (len(followers["items"]), len(following["items"]))
    assert await counts(client, viewer, "tee") == (1, 0)
    # O dono continua vendo o total das proprias listas.
    own_followers = (await client.get("/profiles/tee/followers", headers=auth(t))).json()
    own_following = (await client.get("/profiles/tee/following", headers=auth(t))).json()
    assert await counts(client, t, "tee") == (
        len(own_followers["items"]),
        len(own_following["items"]),
    )


# --- interesses -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    "interests",
    [
        ["a", "b", "c", "d", "e", "f"],
        ["x" * 31],
        [""],
        ["   "],
        ["Física", "física"],
    ],
)
async def test_invalid_interests_are_422(client, interests):
    ana = await make_user(client, "ana")
    r = await client.patch("/me", json={"interests": interests}, headers=auth(ana))
    assert r.status_code == 422, r.text


async def test_interests_roundtrip_and_null_clears(client):
    ana = await make_user(client, "ana")
    r = await client.patch(
        "/me", json={"interests": [" Física ", "ENEM", "x" * 30]}, headers=auth(ana)
    )
    assert r.status_code == 200, r.text
    assert r.json()["interests"] == ["Física", "ENEM", "x" * 30]
    # ausente nao muda
    r = await client.patch("/me", json={"bio": "oi"}, headers=auth(ana))
    assert r.json()["interests"] == ["Física", "ENEM", "x" * 30]
    r = await client.patch("/me", json={"interests": None}, headers=auth(ana))
    assert r.status_code == 200 and r.json()["interests"] == []


async def test_me_has_new_fields(client):
    ana = await make_user(client, "ana")
    me = (await client.get("/me", headers=auth(ana))).json()
    assert me["avatar_file_id"] is None and me["interests"] == []


# --- busca ----------------------------------------------------------------------------------


async def stored_search_text(user_id: str) -> str | None:
    async with SessionLocal() as s:
        return await s.scalar(select(User.search_text).where(User.id == user_id))


async def test_search_text_updated_on_patch(client):
    ana = await make_user(client, "ana")
    r = await client.patch("/me", json={"display_name": "Ána Ação"}, headers=auth(ana))
    assert r.status_code == 200
    assert await stored_search_text(ana["id"]) == "ana acao ana"
    await client.patch("/me", json={"username": "ana_sao"}, headers=auth(ana))
    assert await stored_search_text(ana["id"]) == "ana acao ana_sao"
    await client.patch("/me", json={"display_name": None, "username": None}, headers=auth(ana))
    assert await stored_search_text(ana["id"]) is None


async def test_search_text_is_capped_at_400(client):
    ana = await make_user(client, "ana")
    # 60 + 1 + 30 cabe; o limite protege o formato caso os campos cresçam.
    await client.patch("/me", json={"display_name": "É" * 60}, headers=auth(ana))
    stored = await stored_search_text(ana["id"])
    assert stored == "e" * 60 + " ana" and len(stored) <= 400


@pytest.mark.parametrize(
    "sample", ["Função", "Ação", "Çá", "ÉÈÊ", "São Paulo", "ñandú", "  Ü ", "Probabilidade"]
)
async def test_normalize_search_matches_sql_unaccent(sample):
    """A migration preencheu `search_text` com `lower(unaccent(...))`: Python deve concordar."""
    async with SessionLocal() as s:
        sql = await s.scalar(text("SELECT trim(lower(unaccent(:s)))"), {"s": sample})
    assert normalize_search(sample) == sql


# --- foto de perfil -------------------------------------------------------------------------


async def test_avatar_set_and_removed(client):
    ana = await make_user(client, "ana")
    file_id = await upload(client, ana)
    r = await set_avatar(client, ana, file_id)
    assert r.status_code == 200 and r.json()["avatar_file_id"] == file_id
    assert (await client.get("/me", headers=auth(ana))).json()["avatar_file_id"] == file_id
    r = await set_avatar(client, ana, None)
    assert r.status_code == 200 and r.json()["avatar_file_id"] is None


async def test_avatar_body_requires_file_id_key(client):
    ana = await make_user(client, "ana")
    assert (await client.put("/me/avatar", json={}, headers=auth(ana))).status_code == 422


@pytest.mark.parametrize("birth_date", [MINOR, None])
async def test_avatar_requires_adult(client, birth_date):
    kid = await make_user(client, "kid", birth_date=birth_date)
    file_id = await upload(client, kid)
    r = await set_avatar(client, kid, file_id)
    assert r.status_code == 403, r.text
    assert (await client.get("/me", headers=auth(kid))).json()["avatar_file_id"] is None


async def test_avatar_pdf_is_422(client):
    ana = await make_user(client, "ana")
    file_id = await upload(client, ana, PDF)
    assert (await set_avatar(client, ana, file_id)).status_code == 422


async def test_avatar_of_other_users_file_is_404(client):
    ana = await make_user(client, "ana")
    bia = await make_user(client, "bia", "public")
    bia_file = await upload(client, bia)
    assert_not_found(await set_avatar(client, ana, bia_file), FILE_NOT_FOUND)
    missing = "00000000-0000-0000-0000-000000000000"
    assert_not_found(await set_avatar(client, ana, missing), FILE_NOT_FOUND)


async def test_avatar_refuses_a_file_used_by_a_material(client, catalog):
    ana, current = await with_avatar(client, "ana")
    used = await upload(client, ana)
    material = {
        "subject_id": catalog["subject_id"],
        "kind": "image",
        "title": "Foto do caderno",
        "file_id": used,
    }
    r = await client.post("/materials", json=material, headers=auth(ana))
    assert r.status_code == 201, r.text
    r = await set_avatar(client, ana, used)
    assert r.status_code == 409 and r.json() == {"detail": "Arquivo em uso"}
    # A foto atual nao mudou.
    assert (await client.get("/me", headers=auth(ana))).json()["avatar_file_id"] == current


async def test_avatar_refuses_a_file_attached_to_a_post(client):
    ana = await make_user(client, "ana", "public")
    used = await upload(client, ana)
    post = {
        "kind": "text",
        "body": "oi",
        "visibility": "public",
        "attachment_file_ids": [used],
    }
    r = await client.post("/posts", json=post, headers=auth(ana))
    assert r.status_code == 201, r.text
    r = await set_avatar(client, ana, used)
    assert r.status_code == 409 and r.json() == {"detail": "Arquivo em uso"}


async def test_avatar_accepts_the_current_avatar_again_and_a_free_file(client):
    ana, current = await with_avatar(client, "ana")
    r = await set_avatar(client, ana, current)
    assert r.status_code == 200 and r.json()["avatar_file_id"] == current
    free = await upload(client, ana)
    r = await set_avatar(client, ana, free)
    assert r.status_code == 200 and r.json()["avatar_file_id"] == free


@pytest.mark.parametrize("birth_date", [MINOR, None])
async def test_avatar_cleared_when_birth_date_makes_user_minor(client, birth_date):
    ana, file_id = await with_avatar(client, "ana")
    r = await client.patch("/me", json={"birth_date": birth_date}, headers=auth(ana))
    assert r.status_code == 200, r.text
    assert r.json()["avatar_file_id"] is None
    assert r.json()["profile_visibility"] == "private"
    # Outra requisicao: a limpeza foi gravada, e a foto antiga nao e legivel por terceiros.
    me = (await client.get("/me", headers=auth(ana))).json()
    assert me["avatar_file_id"] is None
    viewer = await make_user(client, "viewer")
    assert_not_found(await link(client, viewer, file_id), FILE_NOT_FOUND)


async def test_avatar_kept_when_adult_edits_profile(client):
    ana, file_id = await with_avatar(client, "ana")
    r = await client.patch("/me", json={"bio": "oi", "birth_date": ADULT}, headers=auth(ana))
    assert r.json()["avatar_file_id"] == file_id


async def test_avatar_readable_by_viewer_who_can_see_profile(client):
    ana = await make_user(client, "ana")
    _, file_id = await with_avatar(client, "bia", "public")
    _, cris_file = await with_avatar(client, "cris", "followers")
    r = await link(client, ana, file_id)
    assert r.status_code == 200, r.text
    content = await client.get(r.json()["path"])
    assert content.status_code == 200 and content.content == PNG
    # `followers`: o cabecalho do perfil e visivel a quem nao segue, e a foto tambem.
    assert (await link(client, ana, cris_file)).status_code == 200


async def test_avatar_not_readable_when_profile_private(client):
    ana = await make_user(client, "ana")
    bia, file_id = await with_avatar(client, "bia", "public")
    await client.patch("/me", json={"profile_visibility": "private"}, headers=auth(bia))
    assert_not_found(await link(client, ana, file_id), FILE_NOT_FOUND)
    assert (await link(client, bia, file_id)).status_code == 200  # o dono sempre le


@pytest.mark.parametrize("blocker", ["viewer", "owner"])
async def test_avatar_not_readable_with_block(client, blocker):
    ana = await make_user(client, "ana")
    bia, file_id = await with_avatar(client, "bia", "public")
    a, b = (ana, bia) if blocker == "viewer" else (bia, ana)
    assert (await client.put(f"/blocks/{b['id']}", headers=auth(a))).status_code == 204
    assert_not_found(await link(client, ana, file_id), FILE_NOT_FOUND)


async def test_avatar_not_readable_when_owner_became_minor(client):
    ana = await make_user(client, "ana")
    bia, file_id = await with_avatar(client, "bia", "public")
    # Pelo PATCH a foto e limpa; mesmo sem passar pelo PATCH (dado antigo), nao e legivel.
    async with SessionLocal() as s:
        await s.execute(
            update(User).where(User.id == bia["id"]).values(birth_date=date.fromisoformat(MINOR))
        )
        await s.commit()
    assert_not_found(await link(client, ana, file_id), FILE_NOT_FOUND)
    r = await client.patch("/me", json={"birth_date": MINOR}, headers=auth(bia))
    assert r.json()["avatar_file_id"] is None


async def test_avatar_not_readable_when_owner_has_no_username(client):
    ana = await make_user(client, "ana")
    bia, file_id = await with_avatar(client, "bia", "public")
    await client.patch("/me", json={"username": None}, headers=auth(bia))
    assert_not_found(await link(client, ana, file_id), FILE_NOT_FOUND)


async def test_old_avatar_not_readable_after_change(client):
    ana = await make_user(client, "ana")
    bia, old = await with_avatar(client, "bia", "public")
    new = await upload(client, bia)
    assert (await set_avatar(client, bia, new)).status_code == 200
    assert_not_found(await link(client, ana, old), FILE_NOT_FOUND)
    assert (await link(client, ana, new)).status_code == 200


async def test_other_users_file_link_is_still_404(client):
    ana = await make_user(client, "ana")
    bia, _ = await with_avatar(client, "bia", "public")
    ordinary = await upload(client, bia)
    assert_not_found(await link(client, ana, ordinary), FILE_NOT_FOUND)


async def test_avatar_does_not_count_towards_unattached_cap(client):
    ana = await make_user(client, "ana")
    ids = [await upload(client, ana) for _ in range(files_service.MAX_UNATTACHED)]
    assert (await set_avatar(client, ana, ids[0])).status_code == 200
    r = await client.post("/files", files={"file": ("a.png", PNG, "image/png")}, headers=auth(ana))
    assert r.status_code == 201, r.text
    # e o teto continua valendo para o resto
    r = await client.post("/files", files={"file": ("a.png", PNG, "image/png")}, headers=auth(ana))
    assert r.status_code == 429, r.text
