"""Teto para o corpo de qualquer requisicao, aplicado antes de o parser ler o upload.

Sem isto o parser multipart do Starlette grava o corpo inteiro em arquivo temporario antes de a
rota poder recusar com 413. Cobre `Content-Length` declarado e corpo em partes sem o cabecalho.
O teto pode depender da rota (envio de áudio).
O proxy reverso deve ter o mesmo teto (ADR 0006).
"""

from collections.abc import Callable

from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

_TOO_LARGE = {"detail": "Corpo da requisicao grande demais"}


class _BodyTooLarge(HTTPException):
    """`HTTPException` porque o FastAPI troca por 400 qualquer outro erro na leitura do corpo."""

    def __init__(self) -> None:
        super().__init__(413, _TOO_LARGE["detail"])


class BodyLimitMiddleware:
    def __init__(self, app: ASGIApp, limit: Callable[[Scope], int]) -> None:
        self.app = app
        self._limit = limit  # função da requisição: o teto depende do caminho

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        limit = self._limit(scope)
        declared = dict(scope["headers"]).get(b"content-length")
        if declared is not None and declared.isdigit() and int(declared) > limit:
            await JSONResponse(_TOO_LARGE, status_code=413)(scope, receive, send)
            return

        received = 0
        started = False

        async def counting_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    raise _BodyTooLarge
            return message

        async def tracking_send(message: Message) -> None:
            nonlocal started
            started = started or message["type"] == "http.response.start"
            await send(message)

        try:
            await self.app(scope, counting_receive, tracking_send)
        except _BodyTooLarge:
            if started:  # resposta ja comecou: nao da para trocar o status
                raise
            await JSONResponse(_TOO_LARGE, status_code=413)(scope, receive, send)
