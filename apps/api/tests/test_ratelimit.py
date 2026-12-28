import asyncio

import pytest
from httpx import ASGITransport, AsyncClient

from estudos.core.config import get_settings
from estudos.core.ratelimit import SlidingWindowLimiter
from estudos.modules.auth import router as auth_router
from tests.conftest import auth, register


class FakeClock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


def test_allows_up_to_limit_then_blocks():
    limiter = SlidingWindowLimiter(3, 60, clock=FakeClock())
    assert [limiter.hit("k") for _ in range(3)] == [0.0, 0.0, 0.0]
    assert limiter.hit("k") > 0


def test_window_slides():
    clock = FakeClock()
    limiter = SlidingWindowLimiter(2, 10, clock=clock)
    limiter.hit("k"), limiter.hit("k")
    assert limiter.hit("k") > 0
    clock.now = 10.5
    assert limiter.hit("k") == 0.0


def test_keys_are_independent():
    limiter = SlidingWindowLimiter(1, 60, clock=FakeClock())
    assert limiter.hit("a") == 0.0
    assert limiter.hit("b") == 0.0
    assert limiter.hit("a") > 0


def test_retry_after_is_time_until_oldest_expires():
    clock = FakeClock()
    limiter = SlidingWindowLimiter(2, 10, clock=clock)
    limiter.hit("k")  # t=0
    clock.now = 3
    limiter.hit("k")  # t=3
    clock.now = 5
    assert limiter.hit("k") == 5.0  # a mais antiga (t=0) expira em t=10


def test_blocked_hits_do_not_extend_the_block():
    clock = FakeClock()
    limiter = SlidingWindowLimiter(1, 10, clock=clock)
    limiter.hit("k")
    for t in (1, 2, 3):
        clock.now = t
        assert limiter.hit("k") > 0
    clock.now = 10.1
    assert limiter.hit("k") == 0.0


def test_reset_clears():
    limiter = SlidingWindowLimiter(1, 60, clock=FakeClock())
    limiter.hit("k")
    limiter.reset()
    assert limiter.hit("k") == 0.0


async def _bad_login(client):
    return await client.post(
        "/auth/login", json={"email": "z@example.com", "password": "errada-123"}
    )


async def test_login_is_throttled_after_10_attempts(client):
    for _ in range(10):
        assert (await _bad_login(client)).status_code == 401
    r = await _bad_login(client)
    assert r.status_code == 429
    assert int(r.headers["Retry-After"]) >= 1


async def test_throttle_state_is_reset_between_tests_part1(client):
    for _ in range(11):
        await _bad_login(client)
    assert (await _bad_login(client)).status_code == 429


async def test_throttle_state_is_reset_between_tests_part2(client):
    assert (await _bad_login(client)).status_code == 401


async def test_register_is_throttled(client):
    codes = []
    for i in range(11):
        r = await client.post(
            "/auth/register", json={"email": f"u{i}@example.com", "password": "curta"}
        )
        codes.append(r.status_code)
    assert codes[:10] == [422] * 10  # senha curta: o limite conta tambem pedidos invalidos
    assert codes[10] == 429


async def test_refresh_is_throttled_after_120_attempts(client):
    for _ in range(120):
        assert (await client.post("/auth/refresh", json={"refresh_token": "x"})).status_code == 401
    assert (await client.post("/auth/refresh", json={"refresh_token": "x"})).status_code == 429


async def test_other_routes_not_throttled(client):
    for _ in range(20):
        assert (await client.get("/health")).status_code == 200


def test_client_key_normalizes_ipv6_to_64_prefix_and_mapped_ipv4():
    from estudos.core.ratelimit import client_key

    assert client_key("203.0.113.7") == "203.0.113.7"
    assert client_key("::ffff:203.0.113.7") == "203.0.113.7"
    a = client_key("2001:db8:1:2:aaaa:bbbb:cccc:dddd")
    b = client_key("2001:db8:1:2:1111:2222:3333:4444")
    assert a == b == "2001:db8:1:2::/64"
    assert client_key("2001:db8:1:3::1") != a
    assert client_key("testclient") == "testclient"  # nao e IP: usa como veio


def test_key_table_is_capped_and_evicts_oldest():
    limiter = SlidingWindowLimiter(1, 60, clock=FakeClock(), max_keys=3)
    for i in range(10):
        limiter.hit(f"k{i}")
    assert len(limiter) <= 3
    assert limiter.hit("k9") > 0  # a chave mais recente continua limitada


def test_eviction_is_least_recently_active_so_hammered_keys_stay_limited():
    limiter = SlidingWindowLimiter(1, 60, clock=FakeClock(), max_keys=3)
    for key in ("a", "b", "c"):
        assert limiter.hit(key) == 0.0
    assert limiter.hit("a") > 0  # "a" continua ativa (bloqueada), logo e a mais recente
    limiter.hit("d")  # estoura o teto: sai a menos recente ("b"), nao a "a"
    assert limiter.hit("a") > 0


def test_wait_for_queries_without_recording():
    clock = FakeClock()
    limiter = SlidingWindowLimiter(2, 10, clock=clock)
    for _ in range(5):
        assert limiter.wait_for("k") == 0.0
    assert len(limiter) == 0  # consultar nao cria chave
    limiter.hit("k")
    assert limiter.wait_for("k") == 0.0
    limiter.hit("k")
    clock.now = 4
    assert limiter.wait_for("k") == 6.0
    clock.now = 10
    assert limiter.wait_for("k") == 0.0


def test_consulting_a_blocked_key_keeps_it_from_being_evicted():
    limiter = SlidingWindowLimiter(1, 60, clock=FakeClock(), max_keys=3)
    for key in ("a", "b", "c"):
        limiter.hit(key)
    assert limiter.wait_for("a") > 0
    limiter.hit("d")  # sai a menos recente ("b"), nao a "a"
    assert limiter.wait_for("a") > 0


# --- limite por conta no login ---

PASSWORD = "senha-forte-123"
WRONG = "errada-123"


@pytest.fixture
def login_clock(monkeypatch):
    clock = FakeClock()
    monkeypatch.setattr(auth_router.login_failures._limiter, "_clock", clock)
    return clock


async def _login(app, ip, email, password):
    """Login vindo do IP `ip` (o limite por IP, 10/min, nao pode mascarar o limite por conta)."""
    transport = ASGITransport(app=app, client=(f"10.0.{ip}.1", 50000))
    async with AsyncClient(transport=transport, base_url="http://test") as c:
        return await c.post("/auth/login", json={"email": email, "password": password})


async def _fail(app, email, times=20):
    for i in range(times):
        r = await _login(app, i, email, WRONG)
        assert r.status_code == 401, (i, r.text)


async def test_login_blocks_account_after_20_failures_from_many_ips(app, client, login_clock):
    tokens = await register(client, "ana@example.com")
    await register(client, "bia@example.com")
    await _fail(app, "ana@example.com")

    r = await _login(app, 100, "ana@example.com", PASSWORD)  # IP novo e senha certa
    assert r.status_code == 429
    assert r.headers["Retry-After"] == "900"
    # A chave e o e-mail em minusculas
    assert (await _login(app, 101, "ANA@Example.com", PASSWORD)).status_code == 429
    # Outra conta nao e afetada, e a sessao que ja existia continua renovando
    assert (await _login(app, 100, "bia@example.com", PASSWORD)).status_code == 200
    refresh = await client.post("/auth/refresh", json={"refresh_token": tokens["refresh_token"]})
    assert refresh.status_code == 200


async def test_login_success_does_not_count(app, client, login_clock):
    await register(client, "ana@example.com")
    for i in range(25):
        assert (await _login(app, i, "ana@example.com", PASSWORD)).status_code == 200
    await _fail(app, "ana@example.com", times=19)
    assert (await _login(app, 50, "ana@example.com", PASSWORD)).status_code == 200
    assert (await _login(app, 51, "ana@example.com", WRONG)).status_code == 401  # a 20a falha
    assert (await _login(app, 52, "ana@example.com", PASSWORD)).status_code == 429


async def test_unknown_email_gets_same_response_and_block(app, client, login_clock):
    await register(client, "ana@example.com")

    async def sequence(email):
        out = []
        for i in range(22):
            r = await _login(app, i, email, WRONG)
            out.append((r.status_code, r.content, sorted(r.headers.items())))
        return out

    existing = await sequence("ana@example.com")
    unknown = await sequence("ninguem@example.com")
    assert existing == unknown
    assert [status for status, _, _ in existing] == [401] * 20 + [429] * 2


async def test_block_expires_after_15_minutes(app, client, login_clock):
    await register(client, "ana@example.com")
    await _fail(app, "ana@example.com")

    # Insistir durante o bloqueio (senha errada ou certa) nao o estende
    for minute, password in ((1, WRONG), (7, PASSWORD), (14, WRONG)):
        login_clock.now = minute * 60
        r = await _login(app, 200 + minute, "ana@example.com", password)
        assert r.status_code == 429
        assert r.headers["Retry-After"] == str(900 - minute * 60)

    login_clock.now = 899
    assert (await _login(app, 30, "ana@example.com", PASSWORD)).status_code == 429
    login_clock.now = 900
    assert (await _login(app, 31, "ana@example.com", PASSWORD)).status_code == 200


async def test_parallel_failures_cannot_exceed_the_account_limit(app, client, login_clock):
    await register(client, "ana@example.com")
    responses = await asyncio.gather(*(_login(app, i, "ana@example.com", WRONG) for i in range(40)))
    codes = [r.status_code for r in responses]
    assert (codes.count(401), codes.count(429)) == (20, 20)


async def test_account_limit_respects_the_setting(app, client, monkeypatch):
    await register(client, "ana@example.com")
    monkeypatch.setattr(get_settings(), "rate_limit_enabled", False)
    await _fail(app, "ana@example.com", times=21)


# --- limite por usuario no feed e na consulta de perfil ---


async def _exhaust_for_one_user_only(client, url):
    ana = await register(client, "ana@example.com")
    bia = await register(client, "bia@example.com")
    first = (await client.get(url, headers=auth(ana))).status_code
    assert first != 429
    for _ in range(59):
        assert (await client.get(url, headers=auth(ana))).status_code == first
    r = await client.get(url, headers=auth(ana))
    assert r.status_code == 429
    assert 1 <= int(r.headers["Retry-After"]) <= 60
    # Mesmo IP, outra conta: nao e afetada. Sem token: 401, sem gastar o limite de ninguem.
    assert (await client.get(url, headers=auth(bia))).status_code == first
    assert (await client.get(url)).status_code == 401
    return ana


async def test_feed_limited_per_user(client):
    ana = await _exhaust_for_one_user_only(client, "/feed?tab=following")
    # As duas abas dividem o mesmo limite
    assert (await client.get("/feed?tab=for_you", headers=auth(ana))).status_code == 429


async def test_profile_lookup_limited_per_user(client):
    ana = await _exhaust_for_one_user_only(client, "/profiles/fulano")
    # O nome consultado nao importa: o limite e de quem consulta
    assert (await client.get("/profiles/sicrano", headers=auth(ana))).status_code == 429


async def test_user_limit_respects_the_setting(client, monkeypatch):
    ana = await register(client, "ana@example.com")
    monkeypatch.setattr(get_settings(), "rate_limit_enabled", False)
    for _ in range(61):
        assert (await client.get("/feed?tab=following", headers=auth(ana))).status_code == 200
