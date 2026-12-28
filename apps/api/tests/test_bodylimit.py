from datetime import UTC, datetime, timedelta
from uuid import uuid4

import jwt
import pytest
from fastapi import FastAPI, Request
from httpx import ASGITransport, AsyncClient

from estudos import main
from estudos.core.bodylimit import BodyLimitMiddleware
from estudos.core.config import get_settings
from estudos.core.security import create_access_token, create_file_token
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


async def test_real_app_cuts_a_streamed_body_on_the_audio_route(client, ana, monkeypatch):
    monkeypatch.setattr(service, "MAX_AUDIO_BYTES", 100)

    async def chunks():  # sem Content-Length
        yield b'--b\r\nContent-Disposition: form-data; name="file"; filename="a.m4a"\r\n\r\n'
        for _ in range(4):
            yield b"x" * 32_000

    headers = {"Content-Type": "multipart/form-data; boundary=b"} | auth(ana)
    r = await client.post(f"/recordings/{uuid4()}/audio", content=chunks(), headers=headers)
    assert r.status_code == 413


# --- multipart sem login: o corpo nem comeca a ser lido ---------------------------------------

_MULTIPART = (b"content-type", b"multipart/form-data; boundary=b")


async def _raw_post(app, path: str, headers: list[tuple[bytes, bytes]]):
    """Chama o app direto no ASGI: `(status, cabecalhos, quantas vezes o corpo foi pedido)`."""
    reads = 0
    sent: list = []

    async def receive():
        nonlocal reads
        reads += 1
        return {"type": "http.request", "body": b"--b--\r\n", "more_body": False}

    async def send(message):
        sent.append(message)

    scope = _scope(path) | {
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "scheme": "http",
        "query_string": b"",
        "root_path": "",
        "server": ("t", 80),
        "client": ("127.0.0.1", 1),
        "headers": headers,
    }
    await app(scope, receive, send)
    return sent[0]["status"], dict(sent[0]["headers"]), reads


def _refused_tokens() -> dict[str, list[tuple[bytes, bytes]]]:
    def bearer(token: str) -> list[tuple[bytes, bytes]]:
        return [_MULTIPART, (b"authorization", f"Bearer {token}".encode())]

    past = datetime.now(UTC) - timedelta(minutes=1)
    claims = {"sub": str(uuid4()), "typ": "access", "exp": past}
    settings = get_settings()
    expired = jwt.encode(claims, settings.jwt_secret, algorithm=settings.jwt_algorithm)
    valid = create_access_token(uuid4())
    return {
        "sem token": [_MULTIPART],
        "lixo": bearer("lixo"),
        "vencido": bearer(expired),
        "token de arquivo": bearer(create_file_token(uuid4())),
        "outro esquema": [_MULTIPART, (b"authorization", f"Basic {valid}".encode())],
        "bearer vazio": [_MULTIPART, (b"authorization", b"Bearer ")],
        "maiusculas": [(b"content-type", b"Multipart/Form-Data; boundary=b")],
        # A rota le o primeiro `Content-Type`; a checagem tem de ler o mesmo.
        "tipo repetido": [_MULTIPART, (b"content-type", b"text/plain")],
    }


@pytest.mark.parametrize("case", list(_refused_tokens()))
@pytest.mark.parametrize("path", ["/files", AUDIO])
async def test_multipart_without_token_is_401_before_reading_body(app, path, case):
    status, headers, reads = await _raw_post(app, path, _refused_tokens()[case])
    assert (status, reads) == (401, 0)
    assert headers[b"www-authenticate"] == b"Bearer"


async def test_declared_length_over_limit_stays_413_without_token(app):
    too_big = (b"content-length", str(11 * MIB).encode())
    status, _, reads = await _raw_post(app, "/files", [_MULTIPART, too_big])
    assert (status, reads) == (413, 0)


async def test_multipart_with_a_valid_token_reaches_the_route(client, ana):
    r = await client.post("/files", files={"file": ("a.pdf", b"%PDF-x")}, headers=auth(ana))
    assert r.status_code == 201, r.text
