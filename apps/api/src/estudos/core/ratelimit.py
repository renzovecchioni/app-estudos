"""Limite de requisicoes por janela deslizante, em memoria (por processo).

Limites conhecidos (docs/decisoes/0001): a chave e o IP do socket, entao atras de proxy reverso
todos parecem o mesmo IP; com mais de uma instancia o limite efetivo multiplica.
"""

import time
from collections import deque
from collections.abc import Callable
from math import ceil

from fastapi import HTTPException, Request, status

from estudos.core.config import get_settings

_SWEEP_ABOVE = 1024  # chaves; acima disso, limpa as que ja expiraram


class SlidingWindowLimiter:
    def __init__(
        self, limit: int, window_seconds: float, clock: Callable[[], float] = time.monotonic
    ) -> None:
        self._limit = limit
        self._window = window_seconds
        self._clock = clock
        self._hits: dict[str, deque[float]] = {}

    def hit(self, key: str) -> float:
        """0.0 se permitido (e registra a chamada); senao, segundos ate poder tentar de novo."""
        now = self._clock()
        cutoff = now - self._window
        calls = self._hits.setdefault(key, deque())
        while calls and calls[0] <= cutoff:
            calls.popleft()
        if len(calls) >= self._limit:
            return calls[0] + self._window - now  # tentativas bloqueadas nao entram na contagem
        calls.append(now)
        if len(self._hits) > _SWEEP_ABOVE:
            self._sweep(cutoff)
        return 0.0

    def _sweep(self, cutoff: float) -> None:
        for key in [k for k, c in self._hits.items() if not c or c[-1] <= cutoff]:
            del self._hits[key]

    def reset(self) -> None:
        self._hits.clear()


_limiters: list[SlidingWindowLimiter] = []


def rate_limit(name: str, limit: int, window_seconds: float):
    """Dependencia FastAPI: 429 com Retry-After quando o IP passa do limite desta rota."""
    limiter = SlidingWindowLimiter(limit, window_seconds)
    _limiters.append(limiter)

    async def dependency(request: Request) -> None:
        if not get_settings().rate_limit_enabled:
            return
        host = request.client.host if request.client else "desconhecido"
        wait = limiter.hit(f"{name}:{host}")
        if wait > 0:
            raise HTTPException(
                status.HTTP_429_TOO_MANY_REQUESTS,
                "Muitas tentativas. Aguarde e tente de novo.",
                headers={"Retry-After": str(max(1, ceil(wait)))},
            )

    return dependency


def reset_all() -> None:
    for limiter in _limiters:
        limiter.reset()
