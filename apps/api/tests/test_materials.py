import json
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from estudos.core.db import SessionLocal
from estudos.core.storage import get_storage
from estudos.modules.files.models import File
from estudos.modules.users.models import User
from tests.conftest import auth
from tests.imagens import make_png

PDF = b"%PDF-1.4\n%fake\n"
PNG = make_png()  # imagem valida: o upload recusa assinatura + zeros


async def _upload(client, tokens, data=PDF):
    r = await client.post(
        "/files", files={"file": ("a.bin", data, "application/octet-stream")}, headers=auth(tokens)
    )
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _create(client, tokens, subject_id, kind="note", title="Resumo", **extra):
    body = {"subject_id": subject_id, "kind": kind, "title": title, **extra}
    return await client.post("/materials", json=body, headers=auth(tokens))


async def test_create_note_link_pdf_image(client, ana, catalog):
    sid = catalog["subject_id"]
    note = await _create(client, ana, sid, body="Lei de Bayes")
    link = await _create(client, ana, sid, "link", "Aula", url="https://exemplo.com/a?b=1")
    pdf = await _create(client, ana, sid, "pdf", "Apostila", file_id=await _upload(client, ana))
    img = await _create(client, ana, sid, "image", "Foto", file_id=await _upload(client, ana, PNG))
    for r in (note, link, pdf, img):
        assert r.status_code == 201, r.text
    assert note.json()["body"] == "Lei de Bayes" and note.json()["kind"] == "note"
    assert link.json()["url"] == "https://exemplo.com/a?b=1"
    assert pdf.json()["file_id"] and img.json()["file_id"]
    keys = {"id", "subject_id", "kind", "title", "body", "url", "file_id", "created_at"}
    assert keys | {"origin", "source_label", "ai_generated"} == set(note.json())
    # Material criado pelo proprio usuario e sempre "own", sem rotulo de origem.
    assert (note.json()["origin"], note.json()["source_label"]) == ("own", None)


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        ("javascript:alert(1)", 422),
        ("data:text/html,x", 422),
        ("file:///etc/passwd", 422),
        ("ftp://x", 422),
        ("http://", 422),
        ("https:///x", 422),
        ("exemplo.com/a", 422),
        ("https://exemplo.com/a?b=1", 201),
        ("http://localhost:8000/x", 201),
    ],
)
async def test_link_scheme_validation(client, ana, catalog, url, expected):
    r = await _create(client, ana, catalog["subject_id"], "link", "L", url=url)
    assert r.status_code == expected, r.text


async def test_kind_field_rules(client, ana, catalog):
    sid = catalog["subject_id"]
    png = await _upload(client, ana, PNG)
    pdf = await _upload(client, ana)
    bad = [
        await _create(client, ana, sid, "note"),  # nota sem corpo
        await _create(client, ana, sid, "note", body="   "),  # corpo em branco
        await _create(client, ana, sid, "note", body="x", url="https://a.com"),
        await _create(client, ana, sid, "note", body="x", file_id=pdf),
        await _create(client, ana, sid, "pdf"),  # pdf sem arquivo
        await _create(client, ana, sid, "pdf", file_id=png),  # pdf apontando para PNG
        await _create(client, ana, sid, "image", file_id=pdf),  # imagem apontando para PDF
        await _create(client, ana, sid, "pdf", file_id=pdf, url="https://a.com"),
        await _create(client, ana, sid, "link", url="https://a.com", file_id=pdf),
        await _create(client, ana, sid, "link", url="https://a.com", body="x"),
        await _create(client, ana, sid, "link"),  # link sem url
        await _create(client, ana, sid, "video", body="x"),  # tipo invalido
        await _create(client, ana, sid, "note", title="", body="x"),
        await _create(client, ana, sid, "note", title="t" * 201, body="x"),
        await _create(client, ana, sid, "note", body="x" * 20001),
    ]
    assert [r.status_code for r in bad] == [422] * len(bad)


async def test_cannot_attach_other_users_file(client, ana, bia, catalog):
    bia_file = await _upload(client, bia)
    r = await _create(client, ana, catalog["subject_id"], "pdf", file_id=bia_file)
    assert r.status_code == 404
    r = await _create(client, ana, catalog["subject_id"], "pdf", file_id=str(uuid4()))
    assert r.status_code == 404


async def test_file_cannot_back_two_materials(client, ana, catalog):
    file_id = await _upload(client, ana)
    first = await _create(client, ana, catalog["subject_id"], "pdf", "1", file_id=file_id)
    second = await _create(client, ana, catalog["subject_id"], "pdf", "2", file_id=file_id)
    assert (first.status_code, second.status_code) == (201, 409)


async def test_material_on_invisible_subject_is_404(client, ana, bia):
    own = (await client.post("/subjects", json={"name": "Da Bia"}, headers=auth(bia))).json()
    assert (await _create(client, ana, own["id"], body="x")).status_code == 404


async def test_list_is_isolated_and_filtered(client, ana, bia, catalog):
    sid = catalog["subject_id"]
    other = (await client.post("/subjects", json={"name": "Outra"}, headers=auth(ana))).json()
    await _create(client, ana, sid, title="Bayes", body="probabilidade condicional")
    await _create(client, ana, sid, "link", "Video de Bayes", url="https://a.com")
    await _create(client, ana, other["id"], title="Cálculo", body="limites")
    await _create(client, bia, sid, title="Da Bia", body="segredo")

    def titles(r):
        assert r.status_code == 200, r.text
        return [m["title"] for m in r.json()]

    h = auth(ana)
    assert titles(await client.get("/materials", headers=h)) == [
        "Cálculo",
        "Video de Bayes",
        "Bayes",
    ]
    assert titles(await client.get("/materials", params={"subject_id": sid}, headers=h)) == [
        "Video de Bayes",
        "Bayes",
    ]
    assert titles(await client.get("/materials", params={"kind": "link"}, headers=h)) == [
        "Video de Bayes"
    ]
    assert titles(await client.get("/materials", params={"q": "CONDICIONAL"}, headers=h)) == [
        "Bayes"
    ]
    assert titles(await client.get("/materials", params={"q": "segredo"}, headers=h)) == []
    assert titles(await client.get("/materials", headers=auth(bia))) == ["Da Bia"]
    assert (await client.get("/materials", params={"kind": "x"}, headers=h)).status_code == 422


async def test_search_wildcards_are_literal(client, ana, catalog):
    sid = catalog["subject_id"]
    for title in ("Cobertura 100%", "Cem por cento", "snake_case", "snakeXcase", "a\\b"):
        await _create(client, ana, sid, title=title, body="x")

    async def search(q):
        r = await client.get("/materials", params={"q": q}, headers=auth(ana))
        return sorted(m["title"] for m in r.json())

    assert await search("100%") == ["Cobertura 100%"]
    assert await search("%") == ["Cobertura 100%"]
    assert await search("_") == ["snake_case"]
    assert await search("\\") == ["a\\b"]


async def test_list_is_capped_at_100(client, ana, catalog):
    for i in range(101):
        await _create(client, ana, catalog["subject_id"], title=f"n{i}", body="x")
    assert len((await client.get("/materials", headers=auth(ana))).json()) == 100


async def test_delete_removes_file_row_and_bytes(client, ana, catalog):
    file_id = await _upload(client, ana)
    async with SessionLocal() as s:
        key = (await s.get(File, UUID(file_id))).storage_key
    assert await get_storage().exists(key)
    m = (await _create(client, ana, catalog["subject_id"], "pdf", file_id=file_id)).json()
    r = await client.delete(f"/materials/{m['id']}", headers=auth(ana))
    assert r.status_code == 204
    assert not await get_storage().exists(key)
    async with SessionLocal() as s:
        assert await s.get(File, UUID(file_id)) is None
    assert (await client.get("/materials", headers=auth(ana))).json() == []


async def test_delete_material_keeps_file_used_elsewhere(client, ana, catalog):
    file_id = await _upload(client, ana, PNG)
    sid = catalog["subject_id"]
    m = (await _create(client, ana, sid, "image", file_id=file_id)).json()
    async with SessionLocal() as s:  # dados antigos: as rotas de hoje recusam o segundo uso
        file = await s.get(File, UUID(file_id))
        owner, key = file.owner_id, file.storage_key
        (await s.get(User, owner)).avatar_file_id = file.id
        await s.commit()

    assert (await client.delete(f"/materials/{m['id']}", headers=auth(ana))).status_code == 204

    assert (await client.get("/materials", headers=auth(ana))).json() == []
    assert await get_storage().exists(key)
    async with SessionLocal() as s:
        assert await s.get(File, UUID(file_id)) is not None
        assert (await s.get(User, owner)).avatar_file_id == UUID(file_id)


async def test_delete_succeeds_even_if_bytes_cannot_be_removed(client, ana, catalog, monkeypatch):
    file_id = await _upload(client, ana)
    m = (await _create(client, ana, catalog["subject_id"], "pdf", file_id=file_id)).json()

    async def boom(self_or_key, *a, **k):
        raise OSError("disco cheio")

    monkeypatch.setattr(type(get_storage()), "delete", boom)
    assert (await client.delete(f"/materials/{m['id']}", headers=auth(ana))).status_code == 204
    assert (await client.get("/materials", headers=auth(ana))).json() == []


async def test_delete_other_users_material_is_404(client, ana, bia, catalog):
    m = (await _create(client, ana, catalog["subject_id"], body="x")).json()
    assert (await client.delete(f"/materials/{m['id']}", headers=auth(bia))).status_code == 404
    assert len((await client.get("/materials", headers=auth(ana))).json()) == 1


# --- flashcards -------------------------------------------------------------


async def _card(client, tokens, subject_id, front="P(A|B)?", back="P(A∩B)/P(B)"):
    return await client.post(
        "/flashcards",
        json={"subject_id": subject_id, "front": front, "back": back},
        headers=auth(tokens),
    )


async def test_flashcard_create_list_search_delete(client, ana, catalog):
    sid = catalog["subject_id"]
    r = await _card(client, ana, sid)
    assert r.status_code == 201, r.text
    assert set(r.json()) == {"id", "subject_id", "front", "back", "ai_generated", "created_at"}
    await _card(client, ana, sid, "Independência", "P(A∩B)=P(A)P(B)")
    h = auth(ana)
    assert len((await client.get("/flashcards", params={"subject_id": sid}, headers=h)).json()) == 2
    found = (await client.get("/flashcards", params={"q": "independ"}, headers=h)).json()
    assert [c["front"] for c in found] == ["Independência"]
    by_back = (await client.get("/flashcards", params={"q": "P(A)P(B)"}, headers=h)).json()
    assert len(by_back) == 1
    assert (await client.delete(f"/flashcards/{r.json()['id']}", headers=h)).status_code == 204
    assert len((await client.get("/flashcards", headers=h)).json()) == 1


async def test_flashcard_validation_and_wildcards(client, ana, catalog):
    sid = catalog["subject_id"]
    assert (await _card(client, ana, sid, "", "x")).status_code == 422
    assert (await _card(client, ana, sid, "x", "")).status_code == 422
    assert (await _card(client, ana, sid, "f" * 501, "x")).status_code == 422
    assert (await _card(client, ana, sid, "x", "b" * 2001)).status_code == 422
    await _card(client, ana, sid, "100% certo", "sim")
    await _card(client, ana, sid, "outro", "nao")
    found = (await client.get("/flashcards", params={"q": "%"}, headers=auth(ana))).json()
    assert [c["front"] for c in found] == ["100% certo"]


async def test_flashcards_are_isolated_and_subject_must_be_visible(client, ana, bia, catalog):
    card = (await _card(client, ana, catalog["subject_id"])).json()
    assert (await client.get("/flashcards", headers=auth(bia))).json() == []
    assert (await client.delete(f"/flashcards/{card['id']}", headers=auth(bia))).status_code == 404
    own = (await client.post("/subjects", json={"name": "Da Bia"}, headers=auth(bia))).json()
    assert (await _card(client, ana, own["id"])).status_code == 404


async def test_materials_require_login(client):
    assert (await client.get("/materials")).status_code == 401
    assert (await client.get("/flashcards")).status_code == 401


async def test_file_row_is_unchanged_when_material_rejected(client, ana, catalog):
    file_id = await _upload(client, ana, PNG)
    r = await _create(client, ana, catalog["subject_id"], "pdf", file_id=file_id)  # tipo errado
    assert r.status_code == 422
    async with SessionLocal() as s:
        assert await s.scalar(select(File).where(File.id == UUID(file_id))) is not None


@pytest.mark.parametrize("bad", ["a\x00b", "a\ud800b"], ids=["nul", "surrogate"])
async def test_text_postgres_refuses_is_422(client, ana, catalog, bad):
    sid = catalog["subject_id"]
    text = json.dumps(bad)
    headers = auth(ana) | {"Content-Type": "application/json"}
    for path, fields in (
        ("/materials", f'"kind": "note", "title": {text}, "body": "x"'),
        ("/materials", f'"kind": "note", "title": "x", "body": {text}'),
        ("/flashcards", f'"front": {text}, "back": "x"'),
        ("/flashcards", f'"front": "x", "back": {text}'),
        ("/subjects", f'"name": {text}'),
        (f"/subjects/{sid}/topics", f'"name": {text}'),
    ):
        body = f'{{"subject_id": "{sid}", {fields}}}'
        r = await client.post(path, content=body, headers=headers)
        assert r.status_code == 422, (path, fields, r.text)
