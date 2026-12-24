import pytest

from tests.conftest import auth

ADULT = "2000-01-01"
MINOR = "2015-01-01"


async def signup(client, email: str, birth_date: str | None = None) -> dict:
    body = {"email": email, "password": "senha-forte-123"}
    if birth_date:
        body["birth_date"] = birth_date
    r = await client.post("/auth/register", json=body)
    assert r.status_code == 201, r.text
    return r.json()


async def patch(client, tokens: dict, **body):
    return await client.patch("/me", json=body, headers=auth(tokens))


async def test_new_user_defaults(client):
    tokens = await signup(client, "ana@example.com")
    me = (await client.get("/me", headers=auth(tokens))).json()
    assert me["timezone"] == "America/Sao_Paulo"
    assert me["profile_visibility"] == "private"
    assert me["username"] is None
    assert me["is_restricted_minor"] is True


async def test_adult_is_not_restricted(client):
    tokens = await signup(client, "ana@example.com", ADULT)
    me = (await client.get("/me", headers=auth(tokens))).json()
    assert me["is_restricted_minor"] is False


async def test_patch_profile_fields_roundtrip(client):
    tokens = await signup(client, "ana@example.com", ADULT)
    r = await patch(
        client, tokens, display_name=" Ana ", bio="Estudo probabilidade", username="Ana_Estuda"
    )
    assert r.status_code == 200, r.text
    me = r.json()
    assert me["display_name"] == "Ana"
    assert me["bio"] == "Estudo probabilidade"
    assert me["username"] == "ana_estuda"
    again = (await client.get("/me", headers=auth(tokens))).json()
    assert again["username"] == "ana_estuda"


async def test_username_conflict_is_case_insensitive(client):
    ana = await signup(client, "ana@example.com", ADULT)
    bia = await signup(client, "bia@example.com", ADULT)
    assert (await patch(client, ana, username="ana_estuda")).status_code == 200
    assert (await patch(client, bia, username="ANA_ESTUDA ")).status_code == 409
    assert (await patch(client, ana, username="ana_estuda")).status_code == 200


@pytest.mark.parametrize("username", ["ab", "com espaço", "a" * 31, "ana!"])
async def test_invalid_username_rejected(client, username):
    tokens = await signup(client, "ana@example.com", ADULT)
    assert (await patch(client, tokens, username=username)).status_code == 422


async def test_username_can_be_cleared(client):
    tokens = await signup(client, "ana@example.com", ADULT)
    await patch(client, tokens, username="ana_estuda")
    r = await patch(client, tokens, username=None)
    assert r.status_code == 200 and r.json()["username"] is None


async def test_invalid_timezone_rejected(client):
    tokens = await signup(client, "ana@example.com", ADULT)
    assert (await patch(client, tokens, timezone="Marte/Phobos")).status_code == 422
    assert (await patch(client, tokens, timezone=None)).status_code == 422
    assert (await patch(client, tokens, timezone="America/Sao_Paulo")).status_code == 200
    assert (await patch(client, tokens, timezone="Europe/Lisbon")).status_code == 200


async def test_blank_display_name_rejected(client):
    tokens = await signup(client, "ana@example.com", ADULT)
    assert (await patch(client, tokens, display_name="   ")).status_code == 422


async def test_bio_too_long_rejected(client):
    tokens = await signup(client, "ana@example.com", ADULT)
    assert (await patch(client, tokens, bio="x" * 281)).status_code == 422


async def test_minor_cannot_make_profile_public(client):
    tokens = await signup(client, "kid@example.com", MINOR)
    assert (await patch(client, tokens, profile_visibility="public")).status_code == 403
    assert (await patch(client, tokens, profile_visibility="followers")).status_code == 403
    assert (await patch(client, tokens, profile_visibility="private")).status_code == 200


async def test_user_without_birth_date_cannot_make_profile_public(client):
    tokens = await signup(client, "ana@example.com")
    assert (await patch(client, tokens, profile_visibility="public")).status_code == 403


async def test_adult_can_make_profile_public(client):
    tokens = await signup(client, "ana@example.com", ADULT)
    r = await patch(client, tokens, profile_visibility="public")
    assert r.status_code == 200 and r.json()["profile_visibility"] == "public"


async def test_birth_date_and_visibility_in_same_patch_use_new_birth_date(client):
    tokens = await signup(client, "ana@example.com")
    r = await patch(client, tokens, birth_date=ADULT, profile_visibility="public")
    assert r.status_code == 200 and r.json()["profile_visibility"] == "public"


async def test_patch_without_fields_keeps_values(client):
    tokens = await signup(client, "ana@example.com", ADULT)
    await patch(client, tokens, display_name="Ana", bio="oi")
    r = await patch(client, tokens)
    assert r.status_code == 200
    assert r.json()["display_name"] == "Ana" and r.json()["bio"] == "oi"


async def test_birth_date_update_still_works(client):
    tokens = await signup(client, "ana@example.com")
    r = await patch(client, tokens, birth_date="2001-05-05")
    assert r.status_code == 200 and r.json()["birth_date"] == "2001-05-05"


async def test_changing_birth_date_to_minor_forces_profile_private(client):
    tokens = await signup(client, "ana@example.com", ADULT)
    await patch(client, tokens, profile_visibility="public")
    r = await patch(client, tokens, birth_date=MINOR)
    assert r.status_code == 200 and r.json()["profile_visibility"] == "private"


async def test_clearing_birth_date_forces_profile_private(client):
    tokens = await signup(client, "ana@example.com", ADULT)
    await patch(client, tokens, profile_visibility="followers")
    r = await patch(client, tokens, birth_date=None)
    assert r.status_code == 200 and r.json()["profile_visibility"] == "private"
    assert (await client.get("/me", headers=auth(tokens))).json()["profile_visibility"] == "private"


async def test_minor_birth_date_with_public_in_same_patch_is_rejected(client):
    tokens = await signup(client, "ana@example.com", ADULT)
    r = await patch(client, tokens, birth_date=MINOR, profile_visibility="public")
    assert r.status_code == 403


@pytest.mark.parametrize(
    "body",
    [
        {"display_name": "An\x00a"},
        {"bio": "oi\x00"},
        {"interests": ["fisica", "quimica\x00organica"]},
        {"username": "ana\x00"},
        {"timezone": "America/Sao_Paulo\x00"},
    ],
    ids=lambda b: next(iter(b)),
)
async def test_nul_character_is_422(client, body):
    """O Postgres recusa NUL em texto: precisa virar 422, nunca 500."""
    tokens = await signup(client, "ana@example.com", ADULT)
    r = await patch(client, tokens, **body)
    assert r.status_code == 422, r.text
