from uuid import uuid4

import pytest
from fastapi import FastAPI, Request
from httpx import ASGITransport, AsyncClient

from estudos import main
from estudos.core.bodylimit import BodyLimitMiddleware
from estudos.modules.files import service
from tests.conftest import auth


def _app(limit: int, calls: list):
    app = FastAPI()
    app.add_middleware(BodyLimitMiddleware, limit=lambda _scope: limit)

    @app.post("/echo")
    async def echo(request: Request):
        calls.append(1)
        return {"size": len(await request.body())}

    return app


async def _post(app, **kwargs):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as c:
        return await c.post("/echo", **kwargs)


async def test_body_under_limit_passes():
    calls: list = []
    r = await _post(_app(100, calls), content=b"x" * 100)
    assert r.status_code == 200 and r.json() == {"size": 100}


async def test_declared_length_over_limit_is_413_before_the_app_runs():
    calls: list = []
    r = await _post(_app(100, calls), content=b"x" * 101)
    assert r.status_code == 413
    assert calls == []


async def test_streamed_body_without_content_length_is_cut_at_the_limit():
    calls: list = []

    async def chunks():
        for _ in range(5):
            yield b"x" * 40  # 200 bytes no total, sem Content-Length

    r = await _post(_app(100, calls), content=chunks())
    assert r.status_code == 413


async def test_real_app_rejects_oversized_upload_before_parsing(client, ana, monkeypatch):
    monkeypatch.setattr(service, "MAX_UPLOAD_BYTES", 100)
    called = []

    async def spy(upload):
        called.append(1)
        return await real(upload)

    real = service.read_upload
    monkeypatch.setattr(service, "read_upload", spy)
    big = b"%PDF-" + b"x" * 300_000  # acima do limite + folga do multipart
    r = await client.post(
        "/files", files={"file": ("a.pdf", big, "application/pdf")}, headers=auth(ana)
    )
    assert r.status_code == 413
    assert called == []  # o corpo foi barrado antes de o endpoint ler o arquivo


# --- teto por rota ---------------------------------------------------------------------------

MIB = 1024 * 1024
SLACK = 64 * 1024
RECORDING = "3f2b8c1e-7a4d-4e5f-9b6a-1c2d3e4f5a6b"
AUDIO = f"/recordings/{RECORDING}/audio"


def _scope(path: str, method: str = "POST", raw: str | None = None) -> dict:
    return {
        "type": "http",
        "method": method,
        "path": path,
        "raw_path": (raw or path).encode(),
        "headers": [],
    }


async def test_limit_depends_on_the_route():
    app = FastAPI()
    app.add_middleware(
        BodyLimitMiddleware, limit=lambda scope: 200 if scope["path"] == "/big" else 100
    )

    @app.post("/big")
    @app.post("/small")
    async def size(request: Request):
        return {"size": len(await request.body())}

    async def chunks():
        for _ in range(3):
            yield b"x" * 50

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as c:
        assert (await c.post("/big", content=b"x" * 150)).json() == {"size": 150}
        assert (await c.post("/big", content=b"x" * 201)).status_code == 413
        assert (await c.post("/small", content=b"x" * 150)).status_code == 413
        assert (await c.post("/big", content=chunks())).json() == {"size": 150}
        assert (await c.post("/small", content=chunks())).status_code == 413


@pytest.mark.parametrize("path", [AUDIO, AUDIO.replace(RECORDING, RECORDING.upper())])
def test_audio_route_gets_the_audio_limit(path):
    assert main.body_limit(_scope(path)) == 40 * MIB + SLACK


@pytest.mark.parametrize(
    "scope",
    [
        _scope("/files"),
        _scope("/recordings"),
        _scope(f"/recordings/{RECORDING}"),
        _scope(f"/recordings/{RECORDING}/notes"),
        _scope(AUDIO, "PUT"),
        _scope(AUDIO, "PATCH"),
        _scope(AUDIO, "GET"),
        _scope(AUDIO, "post"),
        _scope(AUDIO + "/"),
        _scope(AUDIO + "\n"),
        _scope("/" + AUDIO),
        _scope(AUDIO.replace("/audio", "//audio")),
        _scope("/x" + AUDIO),
        _scope(AUDIO + "/../../../files"),
        _scope(f"/recordings/{RECORDING}/audiox"),
        _scope("/recordings/abc/audio"),
        _scope(f"/recordings/{RECORDING.replace('-', '')}/audio"),
        _scope(f"/recordings/{RECORDING}/../{RECORDING}/audio"),
        _scope("/RECORDINGS/" + RECORDING + "/audio"),
        _scope(AUDIO, raw=AUDIO.replace("/audio", "%2Faudio")),
        _scope(AUDIO, raw=AUDIO.replace("audio", "%61udio")),
        _scope("/files", raw=AUDIO),
    ],
    ids=lambda s: f"{s['method']} {s['raw_path'].decode()!r}",
)
def test_everything_else_keeps_the_default_limit(scope):
    assert main.body_limit(scope) == 10 * MIB + SLACK


def test_audio_limit_works_without_raw_path():
    """`raw_path` e opcional no ASGI."""
    scope = _scope(AUDIO)
    del scope["raw_path"]
    assert main.body_limit(scope) == 40 * MIB + SLACK


async def test_real_app_cuts_a_streamed_body_on_the_audio_route(client, monkeypatch):
    monkeypatch.setattr(service, "MAX_AUDIO_BYTES", 100)

    async def chunks():  # sem Content-Length
        yield b'--b\r\nContent-Disposition: form-data; name="file"; filename="a.m4a"\r\n\r\n'
        for _ in range(4):
            yield b"x" * 32_000

    headers = {"Content-Type": "multipart/form-data; boundary=b"}
    r = await client.post(f"/recordings/{uuid4()}/audio", content=chunks(), headers=headers)
    assert r.status_code == 413
