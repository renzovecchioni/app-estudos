"""Salvar um post na biblioteca de uma materia (Fase 4, Task 11)."""

import asyncio
import hashlib
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.config import get_settings
from estudos.core.db import SessionLocal
from estudos.core.imagemeta import strip_image_metadata
from estudos.core.storage import get_storage
from estudos.modules.files.models import File
from estudos.modules.files.service import in_use
from estudos.modules.materials.models import Material
from estudos.modules.social.models import Post, PostAttachment
from estudos.modules.users.models import User
from tests.conftest import auth
from tests.imagens import GPS, make_jpeg, make_jpeg_with_metadata, make_png
from tests.test_follows import MINOR, make_user
from tests.test_posts_create import PDF, QUESTION, publish, upload

PNG = make_png()


async def own_subject(client, who, name="Minha materia") -> str:
    r = await client.post("/subjects", json={"name": name}, headers=auth(who))
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def save_to(client, who, post_id, subject_id):
    return await client.post(
        f"/posts/{post_id}/save-to-subject", json={"subject_id": subject_id}, headers=auth(who)
    )


async def new_post(client, who, **fields) -> str:
    r = await publish(client, who, **fields)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def files_of(user_id: str) -> list[File]:
    async with SessionLocal() as s:
        return list(await s.scalars(select(File).where(File.owner_id == UUID(user_id))))


async def materials_of(user_id: str) -> list[Material]:
    async with SessionLocal() as s:
        query = select(Material).where(Material.user_id == UUID(user_id))
        return list(await s.scalars(query.order_by(Material.source_position)))


def keys_on_disk(user_id: str) -> set[str]:
    """Chaves gravadas no storage local para o usuario (`<id>/<uuid>.<ext>`)."""
    folder = Path(get_settings().storage_local_dir) / user_id
    if not folder.exists():
        return set()
    return {f"{user_id}/{p.name}" for p in folder.iterdir()}


async def assert_no_orphans(user_id: str) -> None:
    """Todo byte no storage do usuario tem linha em `files`, e vice-versa."""
    rows = {f.storage_key for f in await files_of(user_id)}
    assert keys_on_disk(user_id) == rows


async def file_bytes(file_id: str) -> bytes:
    async with SessionLocal() as s:
        record = await s.get(File, UUID(file_id))
    return await get_storage().get(record.storage_key)


async def overwrite_bytes(file_id: str, data: bytes) -> None:
    """Simula um arquivo antigo (anterior a limpeza de metadados) gravado direto no storage."""
    async with SessionLocal() as s:
        record = await s.get(File, UUID(file_id))
        await get_storage().put(record.storage_key, data)
        record.size_bytes = len(data)
        record.sha256 = hashlib.sha256(data).hexdigest()
        await s.commit()


@pytest.fixture
def slow_commit(monkeypatch):
    """Alarga a janela entre inserir e confirmar: as duas requisicoes passam da pre-checagem."""
    original = AsyncSession.commit

    async def commit(self):
        await asyncio.sleep(0.15)
        await original(self)

    monkeypatch.setattr(AsyncSession, "commit", commit)


@pytest.fixture
async def people(client):
    ana = await make_user(client, "ana", "public")
    bia = await make_user(client, "bia")
    return ana, bia


# --- texto e questao ------------------------------------------------------------------------


async def test_text_post_becomes_a_note(client, people):
    ana, bia = people
    sid = await own_subject(client, bia)
    post_id = await new_post(client, ana, title="Bayes", body="Lei de Bayes resumida")
    r = await save_to(client, bia, post_id, sid)
    assert r.status_code == 201, r.text
    [m] = r.json()
    assert m["kind"] == "note" and m["subject_id"] == sid
    assert m["title"] == "Bayes" and m["body"] == "Lei de Bayes resumida"
    assert m["origin"] == "post" and m["source_label"] == "@ana"
    assert m["file_id"] is None and m["url"] is None
    [row] = await materials_of(bia["id"])
    assert row.source_post_id == UUID(post_id) and row.source_position == 0


async def test_title_falls_back_to_the_author(client, people):
    ana, bia = people
    sid = await own_subject(client, bia)
    post_id = await new_post(client, ana)
    [m] = (await save_to(client, bia, post_id, sid)).json()
    assert m["title"] == "Material de @ana"


async def test_author_without_username_is_a_student(client, people):
    ana, bia = people
    sid = await own_subject(client, bia)
    post_id = await new_post(client, ana)
    async with SessionLocal() as s:
        await s.execute(update(User).where(User.id == UUID(ana["id"])).values(username=None))
        await s.commit()
    r = await save_to(client, bia, post_id, sid)
    assert r.status_code == 201, r.text
    [m] = r.json()
    assert m["title"] == "Material de um estudante" and m["source_label"] == "@estudante"


async def test_unanswered_question_never_reveals_the_key(client, people):
    ana, bia = people
    first, second = await own_subject(client, bia, "A"), await own_subject(client, bia, "B")
    post_id = await new_post(client, ana, kind="question", body=None, question=QUESTION)
    [m] = (await save_to(client, bia, post_id, first)).json()
    assert QUESTION["statement"] in m["body"]
    for choice in QUESTION["choices"]:
        assert choice in m["body"]
    assert QUESTION["explanation"] not in m["body"]
    assert "Resposta" not in m["body"]
    # Depois de responder, salvar na OUTRA materia ja traz o gabarito.
    r = await client.post(f"/posts/{post_id}/answer", json={"choice_index": 0}, headers=auth(bia))
    assert r.status_code == 200, r.text
    [revealed] = (await save_to(client, bia, post_id, second)).json()
    assert QUESTION["explanation"] in revealed["body"]
    assert "Resposta: B) P(A e B)/P(B)" in revealed["body"]
    # A copia antiga nao muda: e um retrato do que o usuario podia ver.
    [old] = [x for x in await materials_of(bia["id"]) if str(x.subject_id) == first]
    assert QUESTION["explanation"] not in old.body


async def test_author_saving_own_question_sees_the_key(client, people):
    ana, _ = people
    sid = await own_subject(client, ana)
    post_id = await new_post(client, ana, kind="question", question=QUESTION)
    r = await save_to(client, ana, post_id, sid)
    assert r.status_code == 201, r.text
    [m] = r.json()
    assert m["body"].startswith("Resolvi a lista de hoje")
    assert QUESTION["explanation"] in m["body"] and m["source_label"] == "@ana"


# --- anexos ---------------------------------------------------------------------------------


async def test_attachments_become_materials_with_copied_files(client, people):
    ana, bia = people
    sid = await own_subject(client, bia)
    pdf_id = await upload(client, ana, PDF, "a.pdf", "application/pdf")
    png_id = await upload(client, ana, PNG)
    post_id = await new_post(client, ana, title="Lista 3", attachment_file_ids=[pdf_id, png_id])
    r = await save_to(client, bia, post_id, sid)
    assert r.status_code == 201, r.text
    pdf_m, png_m = r.json()
    assert (pdf_m["kind"], png_m["kind"]) == ("pdf", "image")
    assert pdf_m["title"] == png_m["title"] == "Lista 3"
    assert {pdf_m["file_id"], png_m["file_id"]}.isdisjoint({pdf_id, png_id})
    copies = {str(f.id): f for f in await files_of(bia["id"])}
    async with SessionLocal() as s:
        originals = {str(f.id): f for f in await s.scalars(select(File).where(File.id.in_(
            [UUID(pdf_id), UUID(png_id)]
        )))}  # fmt: skip
    for material, original in ((pdf_m, pdf_id), (png_m, png_id)):
        copy = copies[material["file_id"]]
        assert copy.owner_id == UUID(bia["id"]) and copy.storage_key.startswith(f"{bia['id']}/")
        assert copy.sha256 == originals[original].sha256
        assert copy.mime == originals[original].mime
        assert await file_bytes(material["file_id"]) == await file_bytes(original)
    assert [m.source_position for m in await materials_of(bia["id"])] == [0, 1]
    # A copia conta como "em uso": nao consome a cota de arquivos nao usados.
    async with SessionLocal() as s:
        unused = await s.scalar(
            select(func.count()).where(File.owner_id == UUID(bia["id"]), ~in_use())
        )
    assert unused == 0
    await assert_no_orphans(bia["id"])


async def test_text_of_a_post_with_attachments_goes_with_each_file(client, people):
    ana, bia = people
    sid = await own_subject(client, bia)
    png_id = await upload(client, ana, PNG)
    post_id = await new_post(client, ana, body="Veja a foto", attachment_file_ids=[png_id])
    [m] = (await save_to(client, bia, post_id, sid)).json()
    assert m["kind"] == "image" and m["body"] == "Veja a foto"


async def test_copy_survives_deleting_the_post_and_the_original(client, people):
    ana, bia = people
    sid = await own_subject(client, bia)
    pdf_id = await upload(client, ana, PDF, "a.pdf", "application/pdf")
    post_id = await new_post(client, ana, attachment_file_ids=[pdf_id])
    [m] = (await save_to(client, bia, post_id, sid)).json()
    assert (await client.delete(f"/posts/{post_id}", headers=auth(ana))).status_code == 204
    async with SessionLocal() as s:
        original = await s.get(File, UUID(pdf_id))
        await get_storage().delete(original.storage_key)
        await s.delete(original)
        await s.commit()
    link = await client.get(f"/files/{m['file_id']}/link", headers=auth(bia))
    assert link.status_code == 200, link.text
    content = await client.get(link.json()["path"])
    assert content.status_code == 200 and content.content == PDF
    [listed] = (await client.get("/materials", headers=auth(bia))).json()
    assert listed["id"] == m["id"] and listed["origin"] == "post"


async def test_old_image_with_gps_is_cleaned_in_the_copy(client, people):
    ana, bia = people
    sid = await own_subject(client, bia)
    jpg_id = await upload(client, ana, make_jpeg(), "a.jpg", "image/jpeg")
    post_id = await new_post(client, ana, attachment_file_ids=[jpg_id])
    dirty = make_jpeg_with_metadata()
    await overwrite_bytes(jpg_id, dirty)
    assert GPS in await file_bytes(jpg_id)
    [m] = (await save_to(client, bia, post_id, sid)).json()
    copied = await file_bytes(m["file_id"])
    assert GPS not in copied
    assert copied == strip_image_metadata(dirty, "image/jpeg")
    [copy] = await files_of(bia["id"])
    assert copy.size_bytes == len(copied)
    assert copy.sha256 == hashlib.sha256(copied).hexdigest()


async def test_corrupt_old_image_fails_everything(client, people):
    ana, bia = people
    sid = await own_subject(client, bia)
    pdf_id = await upload(client, ana, PDF, "a.pdf", "application/pdf")
    png_id = await upload(client, ana, PNG)
    post_id = await new_post(client, ana, attachment_file_ids=[pdf_id, png_id])
    await overwrite_bytes(png_id, PNG[:20])  # PNG truncado
    r = await save_to(client, bia, post_id, sid)
    assert r.status_code == 422 and r.json()["detail"] == "Imagem invalida"
    assert await materials_of(bia["id"]) == [] and await files_of(bia["id"]) == []
    assert keys_on_disk(bia["id"]) == set()  # o PDF ja copiado foi apagado


# --- tudo ou nada ---------------------------------------------------------------------------


async def test_failed_copy_leaves_no_partial_material(client, people, monkeypatch):
    ana, bia = people
    sid = await own_subject(client, bia)
    pdf_id = await upload(client, ana, PDF, "a.pdf", "application/pdf")
    png_id = await upload(client, ana, PNG)
    post_id = await new_post(client, ana, attachment_file_ids=[pdf_id, png_id])
    storage_type = type(get_storage())
    original_put = storage_type.put
    calls = []

    async def flaky_put(self, key, data):
        calls.append(key)
        if len(calls) == 2:
            await original_put(self, key, data[:3])  # grava pela metade e falha
            raise OSError("disco cheio")
        await original_put(self, key, data)

    monkeypatch.setattr(storage_type, "put", flaky_put)
    r = await save_to(client, bia, post_id, sid)
    assert r.status_code == 503, r.text
    assert len(calls) == 2
    assert await materials_of(bia["id"]) == []
    assert await files_of(bia["id"]) == []
    assert keys_on_disk(bia["id"]) == set()
    monkeypatch.setattr(storage_type, "put", original_put)
    # Depois da falha, tentar de novo funciona (nada ficou pela metade bloqueando).
    assert (await save_to(client, bia, post_id, sid)).status_code == 201


async def test_insert_conflict_after_copy_removes_the_copied_bytes(client, people, monkeypatch):
    """Outra requisicao grava o mesmo post na mesma materia enquanto esta copia os bytes."""
    ana, bia = people
    sid = await own_subject(client, bia)
    pdf_id = await upload(client, ana, PDF, "a.pdf", "application/pdf")
    post_id = await new_post(client, ana, attachment_file_ids=[pdf_id])
    storage_type = type(get_storage())
    original_put = storage_type.put

    async def racing_put(self, key, data):
        await original_put(self, key, data)
        async with SessionLocal() as s:
            s.add(
                Material(
                    user_id=UUID(bia["id"]),
                    subject_id=UUID(sid),
                    kind="note",
                    title="da outra requisicao",
                    body="x",
                    origin="post",
                    source_post_id=UUID(post_id),
                    source_position=0,
                )
            )
            await s.commit()

    monkeypatch.setattr(storage_type, "put", racing_put)
    r = await save_to(client, bia, post_id, sid)
    assert r.status_code == 409, r.text
    [only] = await materials_of(bia["id"])
    assert only.title == "da outra requisicao"
    assert await files_of(bia["id"]) == [] and keys_on_disk(bia["id"]) == set()


async def test_concurrent_saves_create_once_without_orphans(client, people, slow_commit):
    ana, bia = people
    sid = await own_subject(client, bia)
    pdf_id = await upload(client, ana, PDF, "a.pdf", "application/pdf")
    png_id = await upload(client, ana, PNG)
    post_id = await new_post(client, ana, attachment_file_ids=[pdf_id, png_id])
    results = await asyncio.gather(*[save_to(client, bia, post_id, sid) for _ in range(2)])
    assert sorted(r.status_code for r in results) == [201, 409], [r.text for r in results]
    assert len(await materials_of(bia["id"])) == 2
    assert len(await files_of(bia["id"])) == 2
    await assert_no_orphans(bia["id"])


# --- repeticao, permissao e privacidade -----------------------------------------------------


async def test_same_subject_is_409_other_subject_is_201(client, people):
    ana, bia = people
    first, second = await own_subject(client, bia, "A"), await own_subject(client, bia, "B")
    pdf_id = await upload(client, ana, PDF, "a.pdf", "application/pdf")
    post_id = await new_post(client, ana, attachment_file_ids=[pdf_id])
    assert (await save_to(client, bia, post_id, first)).status_code == 201
    again = await save_to(client, bia, post_id, first)
    assert again.status_code == 409 and again.json()["detail"] == "Este post ja esta nesta materia"
    assert len(await files_of(bia["id"])) == 1  # o 409 nao copiou nada
    assert (await save_to(client, bia, post_id, second)).status_code == 201
    assert len(await materials_of(bia["id"])) == 2
    await assert_no_orphans(bia["id"])


async def test_catalog_subject_is_accepted(client, people, catalog):
    ana, bia = people
    post_id = await new_post(client, ana)
    assert (await save_to(client, bia, post_id, catalog["subject_id"])).status_code == 201


async def test_other_users_subject_is_404_like_a_missing_one(client, people):
    ana, bia = people
    anas = await own_subject(client, ana, "Da Ana")
    post_id = await new_post(client, ana)
    r = await save_to(client, bia, post_id, anas)
    missing = await save_to(client, bia, post_id, str(uuid4()))
    assert r.status_code == missing.status_code == 404
    assert r.json() == missing.json() == {"detail": "Disciplina nao encontrada"}
    assert await materials_of(bia["id"]) == []


async def test_invisible_post_is_404_before_the_subject(client, people):
    ana, bia = people
    sid = await own_subject(client, bia)
    post_id = await new_post(client, ana, visibility="followers")
    r = await save_to(client, bia, post_id, sid)
    # Mesmo com materia invalida, o post vem primeiro: a resposta nao fala da materia.
    other = await save_to(client, bia, post_id, str(uuid4()))
    assert r.status_code == other.status_code == 404
    assert r.json() == other.json() == {"detail": "Post nao encontrado"}


async def test_author_can_save_own_post(client, people):
    ana, _ = people
    sid = await own_subject(client, ana)
    png_id = await upload(client, ana, PNG)
    post_id = await new_post(client, ana, attachment_file_ids=[png_id])
    r = await save_to(client, ana, post_id, sid)
    assert r.status_code == 201, r.text
    assert r.json()[0]["file_id"] != png_id


async def test_restricted_minor_can_save(client, people):
    ana, _ = people
    minor = await make_user(client, None, birth_date=MINOR)
    sid = await own_subject(client, minor)
    post_id = await new_post(client, ana)
    r = await save_to(client, minor, post_id, sid)
    assert r.status_code == 201, r.text


async def test_saved_material_stays_private(client, people):
    ana, bia = people
    carla = await make_user(client, "carla", "public")
    sid = await own_subject(client, bia)
    png_id = await upload(client, ana, PNG)
    post_id = await new_post(client, ana, attachment_file_ids=[png_id])
    [m] = (await save_to(client, bia, post_id, sid)).json()
    mine = (await client.get("/materials", params={"subject_id": sid}, headers=auth(bia))).json()
    assert [x["id"] for x in mine] == [m["id"]]
    for other in (ana, carla):
        listed = await client.get("/materials", params={"subject_id": sid}, headers=auth(other))
        assert listed.json() == []
        link = await client.get(f"/files/{m['file_id']}/link", headers=auth(other))
        assert link.status_code == 404
    # O original continua legivel por quem ve o post; a copia nao e anexo de post nenhum.
    async with SessionLocal() as s:
        attached = await s.scalar(
            select(func.count()).where(PostAttachment.file_id == UUID(m["file_id"]))
        )
    assert attached == 0


async def test_body_must_be_a_subject_id(client, people):
    ana, bia = people
    post_id = await new_post(client, ana)
    r = await client.post(
        f"/posts/{post_id}/save-to-subject",
        json={"subject_id": str(uuid4()), "origin": "own"},
        headers=auth(bia),
    )
    assert r.status_code == 422
    r = await client.post(f"/posts/{post_id}/save-to-subject", json={}, headers=auth(bia))
    assert r.status_code == 422


async def test_save_routes_share_one_rate_limit_bucket(client, people):
    ana, bia = people
    sid = await own_subject(client, bia)
    post_id = await new_post(client, ana)
    for _ in range(25):
        assert (await client.put(f"/posts/{post_id}/saved", headers=auth(bia))).status_code == 204
    codes = [(await save_to(client, bia, post_id, sid)).status_code for _ in range(5)]
    assert codes == [201, 409, 409, 409, 409]
    assert (await save_to(client, bia, post_id, sid)).status_code == 429
    assert (await client.put(f"/posts/{post_id}/saved", headers=auth(bia))).status_code == 429


# --- POST /materials continua so "own" ------------------------------------------------------


async def test_client_cannot_forge_the_origin_of_a_material(client, people, catalog):
    ana, _ = people
    post_id = await new_post(client, ana)
    r = await client.post(
        "/materials",
        json={
            "subject_id": catalog["subject_id"],
            "kind": "note",
            "title": "t",
            "body": "x",
            "origin": "post",
            "source_label": "@alguem",
            "source_post_id": post_id,
            "source_position": 0,
        },
        headers=auth(ana),
    )
    assert r.status_code == 201, r.text
    assert r.json()["origin"] == "own" and r.json()["source_label"] is None
    [row] = await materials_of(ana["id"])
    assert row.source_post_id is None and row.source_position is None


# --- selo de IA -----------------------------------------------------------------------------


@pytest.mark.parametrize("flagged", [True, False])
@pytest.mark.parametrize("attached", [True, False])
async def test_copy_keeps_the_ai_flag_of_the_post(client, people, flagged, attached):
    ana, bia = people
    sid = await own_subject(client, bia)
    files = [await upload(client, ana, PNG)] if attached else []
    post_id = await new_post(client, ana, attachment_file_ids=files)
    async with SessionLocal() as s:
        await s.execute(update(Post).where(Post.id == UUID(post_id)).values(ai_generated=flagged))
        await s.commit()
    r = await save_to(client, bia, post_id, sid)
    assert r.status_code == 201, r.text
    [m] = r.json()
    assert (m["kind"], m["ai_generated"]) == ("image" if attached else "note", flagged)
