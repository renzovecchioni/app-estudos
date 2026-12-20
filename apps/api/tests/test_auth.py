from tests.conftest import auth, register


async def test_register_returns_tokens_and_me_works(client):
    tokens = await register(client)
    r = await client.get("/me", headers=auth(tokens))
    assert r.status_code == 200
    assert r.json()["email"] == "ana@example.com"
    assert "password" not in r.text


async def test_duplicate_email_conflicts_case_insensitive(client):
    await register(client, "ana@example.com")
    r = await client.post(
        "/auth/register", json={"email": "ANA@example.com", "password": "senha-forte-123"}
    )
    assert r.status_code == 409


async def test_weak_password_rejected(client):
    r = await client.post("/auth/register", json={"email": "x@example.com", "password": "123"})
    assert r.status_code == 422


async def test_login_wrong_password_and_unknown_email_look_the_same(client, ana):
    bad = await client.post(
        "/auth/login", json={"email": "ana@example.com", "password": "errada-123"}
    )
    unknown = await client.post(
        "/auth/login", json={"email": "z@example.com", "password": "errada-123"}
    )
    assert bad.status_code == unknown.status_code == 401
    assert bad.json() == unknown.json()


async def test_login_ok(client, ana):
    r = await client.post(
        "/auth/login", json={"email": "ana@example.com", "password": "senha-forte-123"}
    )
    assert r.status_code == 200 and r.json()["refresh_token"]


async def test_protected_routes_require_token(client):
    assert (await client.get("/me")).status_code == 401
    assert (await client.get("/me", headers={"Authorization": "Bearer lixo"})).status_code == 401


async def test_refresh_rotates_and_reuse_revokes_everything(client, ana):
    r1 = await client.post("/auth/refresh", json={"refresh_token": ana["refresh_token"]})
    assert r1.status_code == 200
    new = r1.json()
    assert new["refresh_token"] != ana["refresh_token"]

    # reuso do token antigo = possivel roubo: derruba tambem o token novo
    reuse = await client.post("/auth/refresh", json={"refresh_token": ana["refresh_token"]})
    assert reuse.status_code == 401
    after = await client.post("/auth/refresh", json={"refresh_token": new["refresh_token"]})
    assert after.status_code == 401


async def test_logout_revokes_refresh_token(client, ana):
    r = await client.post("/auth/logout", json={"refresh_token": ana["refresh_token"]})
    assert r.status_code == 204
    again = await client.post("/auth/refresh", json={"refresh_token": ana["refresh_token"]})
    assert again.status_code == 401


async def test_patch_me_birth_date(client, ana):
    r = await client.patch("/me", json={"birth_date": "2010-05-01"}, headers=auth(ana))
    assert r.status_code == 200 and r.json()["birth_date"] == "2010-05-01"
    future = await client.patch("/me", json={"birth_date": "2999-01-01"}, headers=auth(ana))
    assert future.status_code == 422
