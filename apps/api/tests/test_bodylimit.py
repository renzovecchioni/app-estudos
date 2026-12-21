from fastapi import FastAPI, Request
from httpx import ASGITransport, AsyncClient

from estudos.core.bodylimit import BodyLimitMiddleware
from estudos.modules.files import service
from tests.conftest import auth


def _app(limit: int, calls: list):
    app = FastAPI()
    app.add_middleware(BodyLimitMiddleware, limit=lambda: limit)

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
