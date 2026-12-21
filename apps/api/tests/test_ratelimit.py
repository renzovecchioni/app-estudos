from estudos.core.ratelimit import SlidingWindowLimiter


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
