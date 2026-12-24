"""Cliente WebSocket que fala com o app direto pelo protocolo ASGI, sem servidor de verdade.

O app roda em uma tarefa no mesmo laco de eventos do teste, entao usa o mesmo banco e o mesmo
`hub`. `close_code` e o codigo com que o SERVIDOR fechou (None enquanto aberto).
"""

import asyncio
import contextlib
import json
from typing import Any

TIMEOUT = 5.0


class Closed(Exception):
    """O servidor fechou a conexao antes de mandar outro quadro."""


class WsClient:
    def __init__(self, app, path: str = "/ws", query: str = "") -> None:
        self._scope = {
            "type": "websocket",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "scheme": "ws",
            "path": path,
            "raw_path": path.encode(),
            "root_path": "",
            "query_string": query.encode(),
            "headers": [],
            "subprotocols": [],
            "client": ("127.0.0.1", 50000),
            "server": ("test", 80),
        }
        self._app = app
        self._to_app: asyncio.Queue[dict] = asyncio.Queue()
        self._from_app: asyncio.Queue[str | None] = asyncio.Queue()  # None: fechada
        self._accepted = asyncio.Event()
        self._reading = asyncio.Event()  # desligado, o `send` do app fica preso (cliente lento)
        self._reading.set()
        self._task: asyncio.Task | None = None
        self.close_code: int | None = None

    async def connect(self) -> "WsClient":
        await self._to_app.put({"type": "websocket.connect"})
        self._task = asyncio.create_task(self._app(self._scope, self._to_app.get, self._send))
        async with asyncio.timeout(TIMEOUT):
            await self._accepted.wait()
        return self

    async def _send(self, message: dict) -> None:
        if message["type"] == "websocket.accept":
            self._accepted.set()
        elif message["type"] == "websocket.close":
            self._finish(message["code"])
        else:
            await self._reading.wait()
            await self._from_app.put(message["text"])

    def _finish(self, code: int) -> None:
        self.close_code = code
        self._accepted.set()
        self._from_app.put_nowait(None)
        self._to_app.put_nowait({"type": "websocket.disconnect", "code": code})

    def pause(self) -> None:
        self._reading.clear()

    def resume(self) -> None:
        self._reading.set()

    async def send_text(self, text: str) -> None:
        await self._to_app.put({"type": "websocket.receive", "text": text})

    async def send_bytes(self, data: bytes) -> None:
        await self._to_app.put({"type": "websocket.receive", "bytes": data})

    async def send_json(self, data: Any) -> None:
        await self.send_text(json.dumps(data))

    async def receive_text(self, timeout: float = TIMEOUT) -> str:  # noqa: ASYNC109
        """O quadro como veio, byte a byte. `Closed` se o servidor fechou; `TimeoutError`."""
        async with asyncio.timeout(timeout):
            text = await self._from_app.get()
        if text is None:
            self._from_app.put_nowait(None)  # continua fechada para a proxima leitura
            raise Closed(self.close_code)
        return text

    async def receive_json(self, timeout: float = TIMEOUT) -> Any:  # noqa: ASYNC109
        return json.loads(await self.receive_text(timeout))

    async def wait_closed(self, timeout: float = TIMEOUT) -> int:  # noqa: ASYNC109
        """Descarta o que falta ler e devolve o codigo com que o servidor fechou."""
        with contextlib.suppress(Closed):
            while True:
                await self.receive_text(timeout)
        return self.close_code

    async def close(self) -> None:
        """Desconecta (se ainda aberta) e espera o app terminar; erro do app reaparece aqui."""
        if self._task is None:
            return
        self.resume()
        if self.close_code is None:
            await self._to_app.put({"type": "websocket.disconnect", "code": 1000})
        async with asyncio.timeout(TIMEOUT):
            await self._task
