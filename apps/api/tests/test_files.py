import hashlib
import re
from datetime import UTC, datetime, timedelta
from uuid import UUID

import jwt
import pytest
from sqlalchemy import func, select

from estudos.core.config import get_settings
from estudos.core.db import SessionLocal
from estudos.core.security import create_access_token, create_file_token, decode_file_token
from estudos.core.storage import get_storage
from estudos.modules.files import service
from estudos.modules.files.models import File
from estudos.modules.users.models import User
from tests import imagens as im
from tests.conftest import auth

PDF = b"%PDF-1.4\n%fake body\n"
# Imagens validas (o upload recusa o que nao tem estrutura de imagem).
PNG = im.make_png()
JPG = im.make_jpeg()
WEBP = im.make_webp()


def test_sniff_signatures():
    assert service.sniff(PDF) == ("application/pdf", "pdf")
    assert service.sniff(PNG) == ("image/png", "png")
    assert service.sniff(JPG) == ("image/jpeg", "jpg")
    assert service.sniff(WEBP) == ("image/webp", "webp")
    assert service.sniff(b"<html>") is None
    assert service.sniff(b"") is None
    assert service.sniff(b"RIFF\x24\x00\x00\x00WAVEfmt ") is None  # RIFF que nao e WEBP


async def _upload(client, tokens, data=PDF, name="aula.pdf", ctype="application/pdf"):
    return await client.post("/files", files={"file": (name, data, ctype)}, headers=auth(tokens))


async def _user_id(email):
    async with SessionLocal() as s:
        return await s.scalar(select(User.id).where(User.email == email))


async def test_upload_pdf_ok_and_bytes_in_storage(client, ana):
    r = await _upload(client, ana)
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["mime"] == "application/pdf" and body["size_bytes"] == len(PDF)
    async with SessionLocal() as s:
        f = await s.get(File, UUID(body["id"]))
        assert f.sha256 and f.owner_id == await _user_id("ana@example.com")
    assert await get_storage().get(f.storage_key) == PDF


async def test_png_named_pdf_is_stored_as_png(client, ana):
    r = await _upload(client, ana, PNG, name="trapaca.pdf", ctype="application/pdf")
    assert r.status_code == 201
    assert r.json()["mime"] == "image/png"
    async with SessionLocal() as s:
        f = await s.get(File, UUID(r.json()["id"]))
        assert f.storage_key.endswith(".png")


@pytest.mark.parametrize(
    ("data", "name", "ctype", "clean"),
    [
        (im.make_jpeg_with_metadata(), "foto.jpg", "image/jpeg", im.make_jpeg()),
        (im.make_png_with_metadata(), "foto.png", "image/png", im.make_png()),
        (im.make_webp_with_metadata(), "foto.webp", "image/webp", im.make_webp_clean()),
    ],
    ids=["jpeg", "png", "webp"],
)
async def test_upload_strips_image_metadata(client, ana, data, name, ctype, clean):
    r = await _upload(client, ana, data, name=name, ctype=ctype)
    assert r.status_code == 201, r.text
    body = r.json()
    # `size_bytes` e o sha256 sao os do arquivo JA limpo, nao os do original.
    assert body["size_bytes"] == len(clean) < len(data)
    async with SessionLocal() as s:
        f = await s.get(File, UUID(body["id"]))
    assert f.sha256 == hashlib.sha256(clean).hexdigest()
    stored = await get_storage().get(f.storage_key)
    assert stored == clean and im.GPS not in stored
    link = (await client.get(f"/files/{body['id']}/link", headers=auth(ana))).json()
    content = await client.get(link["path"])
    assert content.content == clean and im.GPS not in content.content


async def test_upload_of_image_without_metadata_is_stored_identical(client, ana):
    r = await _upload(client, ana, JPG, name="a.jpg", ctype="image/jpeg")
    assert r.status_code == 201 and r.json()["size_bytes"] == len(JPG)
    async with SessionLocal() as s:
        f = await s.get(File, UUID(r.json()["id"]))
    assert await get_storage().get(f.storage_key) == JPG


@pytest.mark.parametrize(
    "broken",
    [
        im.make_jpeg()[:-2],  # sem EOI
        im.make_png()[:-5],  # IEND truncado
        im.make_webp()[:-3],  # menor que o tamanho RIFF declarado
        b"\xff\xd8\xff" + b"\x00" * 16,  # so a assinatura
    ],
    ids=["jpeg", "png", "webp", "so-assinatura"],
)
async def test_corrupt_image_is_422_and_nothing_is_stored(client, ana, broken):
    r = await _upload(client, ana, broken, name="x.jpg", ctype="image/jpeg")
    assert r.status_code == 422 and r.json()["detail"] == "Imagem invalida"
    async with SessionLocal() as s:
        assert await s.scalar(select(func.count()).select_from(File)) == 0


async def test_pdf_is_not_touched_by_metadata_stripping(client, ana):
    # Limite conhecido: PDF nao e limpo; os bytes originais sao guardados.
    r = await _upload(client, ana, PDF)
    async with SessionLocal() as s:
        f = await s.get(File, UUID(r.json()["id"]))
    assert await get_storage().get(f.storage_key) == PDF


async def test_html_posing_as_image_is_415(client, ana):
    r = await _upload(client, ana, b"<html><script>alert(1)</script>", "x.png", "image/png")
    assert r.status_code == 415


async def test_empty_is_400(client, ana):
    assert (await _upload(client, ana, b"")).status_code == 400


async def test_over_limit_is_413(client, ana, monkeypatch):
    monkeypatch.setattr(service, "MAX_UPLOAD_BYTES", 100)
    assert (await _upload(client, ana, PDF + b"x" * 200)).status_code == 413
    assert (await _upload(client, ana, PDF)).status_code == 201  # abaixo do limite passa


async def test_filename_with_traversal_does_not_affect_key(client, ana):
    r = await _upload(client, ana, PDF, name="../../etc/passwd.pdf")
    assert r.status_code == 201
    uid = await _user_id("ana@example.com")
    async with SessionLocal() as s:
        f = await s.get(File, UUID(r.json()["id"]))
    assert re.fullmatch(rf"{uid}/[0-9a-f-]{{36}}\.pdf", f.storage_key)


async def test_link_and_content_roundtrip(client, ana):
    file_id = (await _upload(client, ana)).json()["id"]
    link = await client.get(f"/files/{file_id}/link", headers=auth(ana))
    assert link.status_code == 200
    body = link.json()
    assert body["expires_in"] == 300
    assert body["path"].startswith(f"/files/{file_id}/content?token=")
    content = await client.get(body["path"])  # sem Authorization
    assert content.status_code == 200
    assert content.content == PDF
    assert content.headers["content-type"] == "application/pdf"


async def test_content_headers(client, ana):
    file_id = (await _upload(client, ana)).json()["id"]
    path = (await client.get(f"/files/{file_id}/link", headers=auth(ana))).json()["path"]
    h = (await client.get(path)).headers
    assert h["x-content-type-options"] == "nosniff"
    assert h["content-disposition"] == 'inline; filename="arquivo.pdf"'
    assert "no-store" in h["cache-control"] and "private" in h["cache-control"]


async def test_other_users_file_link_is_404(client, ana, bia):
    file_id = (await _upload(client, ana)).json()["id"]
    assert (await client.get(f"/files/{file_id}/link", headers=auth(bia))).status_code == 404


async def test_content_requires_valid_token(client, ana):
    first = (await _upload(client, ana)).json()["id"]
    second = (await _upload(client, ana)).json()["id"]
    url = f"/files/{first}/content"
    assert (await client.get(url)).status_code == 401  # sem token
    assert (await client.get(url, params={"token": "lixo"})).status_code == 401
    other = create_file_token(UUID(second))
    assert (await client.get(url, params={"token": other})).status_code == 401  # de outro arquivo
    expired = create_file_token(UUID(first), minutes=-1)
    assert (await client.get(url, params={"token": expired})).status_code == 401
    access = create_access_token(await _user_id("ana@example.com"))
    assert (await client.get(url, params={"token": access})).status_code == 401  # tipo errado


async def test_file_token_is_not_an_access_token(client, ana):
    uid = await _user_id("ana@example.com")
    token = create_file_token(uid)  # sub qualquer: nunca vale como login
    r = await client.get("/enrollments", headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 401


def test_decode_file_token_rejects_access_tokens_and_garbage():
    uid = UUID("00000000-0000-0000-0000-000000000001")
    assert decode_file_token(create_file_token(uid)) == uid
    assert decode_file_token(create_access_token(uid)) is None
    assert decode_file_token("x") is None
    s = get_settings()
    no_typ = jwt.encode(
        {"sub": str(uid), "exp": datetime.now(UTC) + timedelta(minutes=5)},
        s.jwt_secret,
        algorithm=s.jwt_algorithm,
    )
    assert decode_file_token(no_typ) is None


async def test_upload_is_rate_limited(client, ana, monkeypatch):
    monkeypatch.setattr(service, "MAX_UNATTACHED", 1000)  # isola o rate limit da cota
    codes = [(await _upload(client, ana)).status_code for _ in range(31)]
    assert codes[:30] == [201] * 30
    assert codes[30] == 429


async def test_upload_requires_login(client):
    r = await client.post("/files", files={"file": ("a.pdf", PDF, "application/pdf")})
    assert r.status_code == 401


@pytest.mark.parametrize("path", ["/files/not-a-uuid/link", "/files/not-a-uuid/content"])
async def test_bad_id_is_422(client, ana, path):
    assert (await client.get(path, headers=auth(ana))).status_code == 422


async def test_unattached_uploads_are_capped_per_user(client, ana, bia, catalog, monkeypatch):
    # Arquivos enviados e nunca anexados a um material nao podem acumular sem limite.
    monkeypatch.setattr(service, "MAX_UNATTACHED", 2)
    first = (await _upload(client, ana)).json()["id"]
    assert (await _upload(client, ana)).status_code == 201
    over = await _upload(client, ana)
    assert over.status_code == 429, over.text
    # o limite e por usuario
    assert (await _upload(client, bia)).status_code == 201
    # anexar o arquivo a um material libera espaco
    r = await client.post(
        "/materials",
        json={
            "subject_id": str(catalog["subject_id"]),
            "kind": "pdf",
            "title": "Aula",
            "file_id": first,
        },
        headers=auth(ana),
    )
    assert r.status_code == 201, r.text
    assert (await _upload(client, ana)).status_code == 201


async def test_concurrent_uploads_cannot_exceed_the_cap(client, ana, monkeypatch):
    import asyncio

    monkeypatch.setattr(service, "MAX_UNATTACHED", 2)
    results = await asyncio.gather(*[_upload(client, ana) for _ in range(6)])
    codes = sorted(r.status_code for r in results)
    assert codes == [201, 201, 429, 429, 429, 429], codes
    async with SessionLocal() as s:
        owner = await _user_id("ana@example.com")
        total = await s.scalar(select(func.count()).select_from(File).where(File.owner_id == owner))
    assert total == 2


async def test_files_attached_to_a_post_do_not_count_towards_unattached_cap(client):
    from tests.test_follows import make_user

    ana = await make_user(client, "ana", "public")
    ids = [
        (await _upload(client, ana, PNG, "a.png", "image/png")).json()["id"]
        for _ in range(service.MAX_UNATTACHED)
    ]
    over = await _upload(client, ana, PNG, "a.png", "image/png")
    assert over.status_code == 429
    r = await client.post(
        "/posts",
        json={
            "kind": "text",
            "body": "fotos",
            "visibility": "public",
            "attachment_file_ids": ids[:4],
        },
        headers=auth(ana),
    )
    assert r.status_code == 201, r.text
    assert (await _upload(client, ana, PNG, "a.png", "image/png")).status_code == 201
    # os 16 restantes + o novo = 17 < 20; o teto continua valendo para o resto
    for _ in range(3):
        assert (await _upload(client, ana, PNG, "a.png", "image/png")).status_code == 201
    assert (await _upload(client, ana, PNG, "a.png", "image/png")).status_code == 429
