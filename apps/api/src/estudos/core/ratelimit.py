"""Limite de requisicoes por janela deslizante, em memoria (por processo).

Limites conhecidos (docs/decisoes/0001): a chave e o IP do socket, entao atras de proxy reverso
todos parecem o mesmo IP; com mais de uma instancia o limite efetivo multiplica.
"""

import ipaddress
import time
from collections import OrderedDict, deque
from collections.abc import Callable
from math import ceil

from fastapi import HTTPException, Request, status

from estudos.core.config import get_settings
from estudos.core.deps import CurrentUser

_MAX_KEYS = (
    10_000  # teto da tabela; passou disso, limpa expiradas e depois descarta as mais antigas
)


class SlidingWindowLimiter:
    def __init__(
        self,
        limit: int,
        window_seconds: float,
        clock: Callable[[], float] = time.monotonic,
        max_keys: int = _MAX_KEYS,
    ) -> None:
        self._limit = limit
        self._window = window_seconds
        self._clock = clock
        self._max_keys = max_keys
        self._hits: OrderedDict[str, deque[float]] = OrderedDict()  # do menos ao mais recente
        self._last_sweep = clock()

    def __len__(self) -> int:
        return len(self._hits)

    def hit(self, key: str) -> float:
        """0.0 se permitido (e registra a chamada); senao, segundos ate poder tentar de novo."""
        now = self._clock()
        cutoff = now - self._window
        calls = self._hits.setdefault(key, deque())
        self._hits.move_to_end(key)
        while calls and calls[0] <= cutoff:
            calls.popleft()
        if len(calls) >= self._limit:
            return calls[0] + self._window - now  # tentativas bloqueadas nao entram na contagem
        calls.append(now)
        if len(self._hits) > self._max_keys:
            self._shrink(now, cutoff)
        return 0.0

    def wait_for(self, key: str) -> float:
        """Como `hit`, mas so consulta: nao registra a chamada nem cria a chave."""
        calls = self._hits.get(key)
        if calls is None:
            return 0.0
        now = self._clock()
        while calls and calls[0] <= now - self._window:
            calls.popleft()
        if len(calls) < self._limit:
            return 0.0
        self._hits.move_to_end(key)  # chave sob ataque nao pode ser a descartada pelo teto
        return calls[0] + self._window - now

    def _shrink(self, now: float, cutoff: float) -> None:
        # Varre no maximo uma vez por janela (evita custo O(n) a cada chamada sob ataque).
        if now - self._last_sweep >= self._window:
            self._last_sweep = now
            for key in [k for k, c in self._hits.items() if not c or c[-1] <= cutoff]:
                del self._hits[key]
        while len(self._hits) > self._max_keys:
            self._hits.popitem(last=False)  # a chave menos recentemente ativa

    def reset(self) -> None:
        self._hits.clear()


def client_key(host: str) -> str:
    """IPv4 como veio; IPv4 mapeado em IPv6 vira IPv4; IPv6 vira o prefixo /64 (um cliente
    controla um /64 inteiro, entao limitar por endereco completo seria trivial de contornar)."""
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return host
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped is not None:
            return str(ip.ipv4_mapped)
        return str(ipaddress.ip_network(f"{ip}/64", strict=False))
    return str(ip)


_limiters: list[SlidingWindowLimiter] = []


def _register(limiter: SlidingWindowLimiter) -> SlidingWindowLimiter:
    _limiters.append(limiter)  # para o `reset_all`
    return limiter


def _refuse_if_waiting(wait: float) -> None:
    if wait > 0:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "Muitas tentativas. Aguarde e tente de novo.",
            headers={"Retry-After": str(max(1, ceil(wait)))},
        )


def rate_limit(name: str, limit: int, window_seconds: float):
    """Dependencia FastAPI: 429 com Retry-After quando o IP passa do limite desta rota."""
    limiter = _register(SlidingWindowLimiter(limit, window_seconds))

    async def dependency(request: Request) -> None:
        if not get_settings().rate_limit_enabled:
            return
        host = request.client.host if request.client else "desconhecido"
        _refuse_if_waiting(limiter.hit(f"{name}:{client_key(host)}"))

    return dependency


def user_rate_limit(name: str, limit: int, window_seconds: float):
    """Como `rate_limit`, mas por conta: a chave e o `id` de quem chama (exige token)."""
    limiter = _register(SlidingWindowLimiter(limit, window_seconds))

    async def dependency(user: CurrentUser) -> None:
        if not get_settings().rate_limit_enabled:
            return
        _refuse_if_waiting(limiter.hit(f"{name}:{user.id}"))

    return dependency


class FailureLimit:
    """Limite de FALHAS por chave (ex.: senha errada por e-mail): `check` consulta, `fail` conta.

    Para o limite valer com pedidos simultaneos, nao pode haver `await` entre os dois.
    """

    def __init__(self, limit: int, window_seconds: float) -> None:
        self._limiter = _register(SlidingWindowLimiter(limit, window_seconds))

    def check(self, key: str) -> None:
        if get_settings().rate_limit_enabled:
            _refuse_if_waiting(self._limiter.wait_for(key))

    def fail(self, key: str) -> None:
        if get_settings().rate_limit_enabled:
            self._limiter.hit(key)


def reset_all() -> None:
    for limiter in _limiters:
        limiter.reset()
