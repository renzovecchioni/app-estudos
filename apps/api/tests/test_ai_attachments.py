"""Anexos do Tutor: imagens e PDF do proprio usuario, com limites e travas."""

import asyncio
import io
from functools import partial
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from pypdf import PdfWriter
from pypdf._page import PageObject
from sqlalchemy import select
from sqlalchemy.exc import DBAPIError

from estudos.core.db import SessionLocal
from estudos.core.storage import get_storage
from estudos.modules.ai import attachments
from estudos.modules.ai.attachments import (
    AttachmentError,
    LoadedAttachments,
    extract_pdf_text,
    load_attachments,
    material_pdf_text,
)
from estudos.modules.ai.models import AiConversation, AiMessage, AiMessageFile
from estudos.modules.ai.providers.base import LLMBlock
from estudos.modules.files.models import File
from estudos.modules.users.models import User
from tests import imagens as im

MIB = 1024 * 1024
PNG = im.make_png()
JPG = im.make_jpeg()
WEBP = im.make_webp()


def make_pdf(pages: list[str]) -> bytes:
    """PDF minimo e valido, uma linha de texto (Helvetica) por pagina."""
    objs: list[bytes] = [b"<< /Type /Catalog /Pages 2 0 R >>", b"", b""]
    kids = []
    for text in pages:
        page_no, content_no = len(objs) + 1, len(objs) + 2
        kids.append(f"{page_no} 0 R")
        escaped = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
        stream = f"BT /F1 12 Tf 20 700 Td ({escaped}) Tj ET".encode("latin-1")
        objs.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents {content_no} 0 R "
            f"/Resources << /Font << /F1 3 0 R >> >> >>".encode()
        )
        objs.append(b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream")
    objs[1] = f"<< /Type /Pages /Kids [{' '.join(kids)}] /Count {len(kids)} >>".encode()
    objs[2] = b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i, body in enumerate(objs, start=1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % i + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)
    for off in offsets:
        out += b"%010d 00000 n \n" % off
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)
    return bytes(out)


def blank_pdf(pages: int) -> bytes:
    writer = PdfWriter()
    for _ in range(pages):
        writer.add_blank_page(200, 200)
    buf = io.BytesIO()
    writer.write(buf)
    return buf.getvalue()


def encrypted_pdf() -> bytes:
    writer = PdfWriter()
    writer.add_blank_page(200, 200)
    writer.encrypt("segredo", algorithm="RC4-128")
    buf = io.BytesIO()
    writer.write(buf)
    return buf.getvalue()


async def make_user(email: str = "ana@example.com") -> UUID:
    async with SessionLocal() as s:
        user = User(email=email, password_hash="x")
        s.add(user)
        await s.commit()
        return user.id


async def make_file(
    owner_id: UUID, data: bytes, mime: str, *, size: int | None = None, name: str = "a.bin"
) -> UUID:
    """Grava os bytes no storage de teste e a linha em `files` (o mime e o gravado, ja
    decidido pela assinatura no upload; `name` so existe para provar que ele e ignorado)."""
    key = f"{owner_id}/{uuid4()}-{name}"
    await get_storage().put(key, data)
    async with SessionLocal() as s:
        record = File(
            owner_id=owner_id,
            storage_key=key,
            mime=mime,
            size_bytes=len(data) if size is None else size,
            sha256="0" * 64,
        )
        s.add(record)
        await s.commit()
        return record.id


async def load(user_id: UUID, ids: list[UUID], *, lock: bool = False) -> LoadedAttachments:
    async with SessionLocal() as s:
        user = await s.get(User, user_id)
        return await load_attachments(s, get_storage(), user, ids, lock=lock)


async def load_error(user_id: UUID, ids: list[UUID], **kw) -> HTTPException:
    with pytest.raises(HTTPException) as info:
        await load(user_id, ids, **kw)
    return info.value


async def test_foreign_or_missing_file_is_404():
    ana = await make_user("ana@example.com")
    bia = await make_user("bia@example.com")
    foreign = await make_file(bia, PNG, "image/png")
    missing = await load_error(ana, [uuid4()])
    other = await load_error(ana, [foreign])
    assert missing.status_code == other.status_code == 404
    assert missing.detail == other.detail


async def test_image_over_5_mib_is_422_and_exactly_5_mib_passes():
    ana = await make_user()
    exact = await make_file(ana, PNG + b"\0" * (5 * MIB - len(PNG)), "image/png")
    big = await make_file(ana, PNG + b"\0" * (5 * MIB + 1 - len(PNG)), "image/png")
    loaded = await load(ana, [exact])
    assert len(loaded.images) == 1 and len(loaded.images[0].data) == 5 * MIB
    err = await load_error(ana, [big])
    assert err.status_code == 422 and err.detail == "imagem grande demais para análise"


async def test_image_size_is_rechecked_after_reading_bytes():
    ana = await make_user()
    liar = await make_file(ana, PNG + b"\0" * (5 * MIB), "image/png", size=100)
    err = await load_error(ana, [liar])
    assert err.status_code == 422 and err.detail == "imagem grande demais para análise"


async def test_more_than_3_images_or_2_pdfs_is_422():
    ana = await make_user()
    images = [await make_file(ana, PNG, "image/png") for _ in range(4)]
    assert (await load_error(ana, images)).status_code == 422
    assert len((await load(ana, images[:3])).images) == 3
    pdfs = [await make_file(ana, make_pdf(["ola"]), "application/pdf") for _ in range(2)]
    assert (await load_error(ana, pdfs)).status_code == 422


async def test_png_declared_but_renamed_pdf_follows_stored_mime_not_filename():
    ana = await make_user()
    sneaky = await make_file(ana, PNG, "image/png", name="trabalho.pdf")
    loaded = await load(ana, [sneaky])
    assert loaded.pdf_text is None
    assert loaded.images == [LLMBlock(kind="image", text=None, mime="image/png", data=PNG)]
    # E o inverso: PDF guardado com nome de imagem.
    pdf = await make_file(ana, make_pdf(["conteudo"]), "application/pdf", name="foto.png")
    loaded = await load(ana, [pdf])
    assert loaded.images == [] and loaded.pdf_text == "conteudo"


@pytest.mark.parametrize("mime", ["image/gif", "audio/mpeg", "text/plain"])
async def test_other_stored_mime_is_422(mime):
    ana = await make_user()
    odd = await make_file(ana, b"GIF89a....", mime)
    err = await load_error(ana, [odd])
    assert err.status_code == 422 and isinstance(err.detail, str)


async def test_duplicate_ids_are_collapsed_before_counting():
    ana = await make_user()
    a, b, c = [await make_file(ana, PNG, "image/png") for _ in range(3)]
    loaded = await load(ana, [a, a, b, a, c, b])  # 6 ids, 3 distintos
    assert [f.id for f in loaded.files] == [a, b, c]
    assert len(loaded.images) == 3


async def test_mixed_images_and_pdf_keep_input_order():
    ana = await make_user()
    img1 = await make_file(ana, PNG, "image/png")
    pdf = await make_file(ana, make_pdf(["texto do pdf"]), "application/pdf")
    img2 = await make_file(ana, JPG, "image/jpeg")
    img3 = await make_file(ana, WEBP, "image/webp")
    loaded = await load(ana, [img1, pdf, img2, img3])
    assert [f.id for f in loaded.files] == [img1, pdf, img2, img3]
    assert [b.mime for b in loaded.images] == ["image/png", "image/jpeg", "image/webp"]
    assert [b.data for b in loaded.images] == [PNG, JPG, WEBP]
    assert loaded.pdf_text == "texto do pdf" and loaded.pdf_truncated is False


async def test_no_attachments_is_empty():
    ana = await make_user()
    loaded = await load(ana, [])
    assert loaded == LoadedAttachments(images=[], pdf_text=None, pdf_truncated=False, files=[])


async def test_pdf_text_extracted_and_capped_at_20000_chars_with_flag():
    ana = await make_user()
    exact = await make_file(ana, make_pdf(["a" * 20000]), "application/pdf")
    loaded = await load(ana, [exact])
    assert loaded.pdf_text == "a" * 20000 and loaded.pdf_truncated is False
    over = await make_file(ana, make_pdf(["b" * 20001]), "application/pdf")
    loaded = await load(ana, [over])
    assert loaded.pdf_text == "b" * 20000 and loaded.pdf_truncated is True


async def test_encrypted_empty_scanned_and_31_page_pdfs_are_422_with_code():
    ana = await make_user()
    cases = {
        "encrypted": encrypted_pdf(),
        "empty": blank_pdf(0),
        "no_text": blank_pdf(2),  # "escaneado": paginas sem camada de texto
        "too_many_pages": blank_pdf(31),
    }
    for code, data in cases.items():
        file_id = await make_file(ana, data, "application/pdf")
        err = await load_error(ana, [file_id])
        assert err.status_code == 422, code
        assert err.detail["code"] == code and err.detail["message"], code


async def test_corrupt_pdf_is_unreadable_422_not_500():
    ana = await make_user()
    for junk in (b"%PDF-1.4\n" + bytes(range(256)) * 4, b"%PDF-", b"%PDF-1.7\n1 0 obj << /A"):
        file_id = await make_file(ana, junk, "application/pdf")
        err = await load_error(ana, [file_id])
        assert err.status_code == 422 and err.detail["code"] == "unreadable"


async def test_file_already_used_by_another_message_is_409():
    ana = await make_user()
    file_id = await make_file(ana, PNG, "image/png")
    await _attach_to_new_message(ana, file_id)
    for lock in (False, True):
        err = await load_error(ana, [file_id], lock=lock)
        assert err.status_code == 409


async def _attach_to_new_message(user_id: UUID, file_id: UUID) -> None:
    async with SessionLocal() as s:
        conversation = AiConversation(user_id=user_id, title="t")
        s.add(conversation)
        await s.flush()
        message = AiMessage(
            conversation_id=conversation.id, user_id=user_id, role="user", content="oi"
        )
        s.add(message)
        await s.flush()
        s.add(AiMessageFile(message_id=message.id, position=0, file_id=file_id))
        await s.commit()


async def _try_lock(file_id: UUID) -> bool:
    """`True` se outra sessao consegue travar a linha agora (sem esperar)."""
    async with SessionLocal() as other:
        try:
            await other.execute(
                select(File.id).where(File.id == file_id).with_for_update(nowait=True)
            )
        except DBAPIError:
            return False
        return True


async def test_file_is_locked_for_update_when_referencing():
    ana = await make_user()
    file_id = await make_file(ana, PNG, "image/png")
    async with SessionLocal() as s:
        user = await s.get(User, ana)
        await load_attachments(s, get_storage(), user, [file_id], lock=True)
        assert await _try_lock(file_id) is False  # transacao ainda aberta: linha travada
        await s.rollback()
    assert await _try_lock(file_id) is True


async def test_lock_false_does_not_lock():
    ana = await make_user()
    file_id = await make_file(ana, PNG, "image/png")
    async with SessionLocal() as s:
        user = await s.get(User, ana)
        await load_attachments(s, get_storage(), user, [file_id], lock=False)
        assert await _try_lock(file_id) is True
        await s.rollback()


async def test_lock_is_taken_before_the_in_use_check():
    """Quem esta usando o arquivo agora (transacao aberta) faz o 2o chamador esperar e, depois
    do commit, receber 409: a trava vem ANTES da conferencia de uso."""
    ana = await make_user()
    file_id = await make_file(ana, PNG, "image/png")
    async with SessionLocal() as first:
        await first.execute(select(File).where(File.id == file_id).with_for_update())

        async def second():
            return await load_error(ana, [file_id], lock=True)

        task = asyncio.create_task(second())
        await asyncio.sleep(0.5)
        assert not task.done()  # esperando a trava do primeiro
        conversation = AiConversation(user_id=ana, title="t")
        first.add(conversation)
        await first.flush()
        message = AiMessage(conversation_id=conversation.id, user_id=ana, role="user", content="x")
        first.add(message)
        await first.flush()
        first.add(AiMessageFile(message_id=message.id, position=0, file_id=file_id))
        await first.commit()
    err = await asyncio.wait_for(task, timeout=10)
    assert err.status_code == 409


async def test_missing_bytes_in_storage_is_404_not_500():
    ana = await make_user()
    file_id = await make_file(ana, PNG, "image/png")
    async with SessionLocal() as s:
        record = await s.get(File, file_id)
        await get_storage().delete(record.storage_key)
    assert (await load_error(ana, [file_id])).status_code == 404


# --- extract_pdf_text (funcao pura) ---------------------------------------------------------
def test_extract_returns_text_and_flag():
    assert extract_pdf_text(make_pdf(["Ola mundo"])) == ("Ola mundo", False)


def test_extract_normalizes_whitespace_and_controls():
    raw = "a\x00b\x07c  \t d \r\n\r\n\r\n\r\ne   "
    assert attachments._normalize(raw) == "abc d\n\ne"


def test_extract_cap_is_applied_after_normalization():
    # 30000 caracteres brutos viram bem menos depois de colapsar espacos: nao corta nem avisa.
    text, truncated = extract_pdf_text(make_pdf(["ab " + " " * 29000 + "cd"]))
    assert text == "ab cd" and truncated is False


def test_extract_stops_once_the_cap_is_reached(monkeypatch):
    calls = []
    original = PageObject.extract_text

    def counting(self, *a, **kw):
        calls.append(1)
        return original(self, *a, **kw)

    monkeypatch.setattr(PageObject, "extract_text", counting)
    text, truncated = extract_pdf_text(make_pdf(["x" * 8000] * 30))
    assert len(text) == 20000 and truncated is True
    assert len(calls) == 3  # 3 paginas passam de 20.000; as outras 27 nem sao lidas


def test_extract_page_limit_holds_even_with_lots_of_text(monkeypatch):
    calls = []
    original = PageObject.extract_text
    monkeypatch.setattr(
        PageObject, "extract_text", lambda self, *a, **kw: calls.append(1) or original(self)
    )
    with pytest.raises(AttachmentError) as info:
        extract_pdf_text(make_pdf(["x" * 8000] * 31))
    assert info.value.code == "too_many_pages" and calls == []


def test_extract_30_pages_is_accepted():
    text, truncated = extract_pdf_text(make_pdf(["p"] * 30))
    assert text == "\n".join(["p"] * 30) and truncated is False


def test_attachment_error_codes_have_fixed_messages():
    assert set(attachments.ATTACHMENT_MESSAGES) == {
        "encrypted",
        "empty",
        "no_text",
        "too_many_pages",
        "unreadable",
    }
    assert all(attachments.ATTACHMENT_MESSAGES.values())


# --- material_pdf_text (PDFs da biblioteca no contexto) -------------------------------------
async def _material_text(user_id: UUID, file_id: UUID) -> str | None:
    async with SessionLocal() as s:
        record = await s.get(File, file_id)
        fn = partial(material_pdf_text, s, get_storage())
        return await fn(record)


async def test_material_pdf_text_returns_text_on_success():
    ana = await make_user()
    file_id = await make_file(ana, make_pdf(["conteudo da biblioteca"]), "application/pdf")
    assert await _material_text(ana, file_id) == "conteudo da biblioteca"


async def test_material_pdf_text_is_capped_at_20000():
    ana = await make_user()
    file_id = await make_file(ana, make_pdf(["z" * 25000]), "application/pdf")
    assert await _material_text(ana, file_id) == "z" * 20000


async def test_material_pdf_text_returns_none_on_every_failure():
    ana = await make_user()
    bad = {
        "encrypted": (encrypted_pdf(), "application/pdf"),
        "empty": (blank_pdf(0), "application/pdf"),
        "no_text": (blank_pdf(1), "application/pdf"),
        "too_many_pages": (blank_pdf(31), "application/pdf"),
        "unreadable": (b"%PDF-1.4\n" + bytes(range(256)), "application/pdf"),
        "not_a_pdf": (PNG, "image/png"),
    }
    for name, (data, mime) in bad.items():
        file_id = await make_file(ana, data, mime)
        assert await _material_text(ana, file_id) is None, name
    gone = await make_file(ana, make_pdf(["x"]), "application/pdf")
    async with SessionLocal() as s:
        await get_storage().delete((await s.get(File, gone)).storage_key)
    assert await _material_text(ana, gone) is None


async def test_extraction_runs_off_the_event_loop(monkeypatch):
    seen = []
    real = attachments.extract_pdf_text

    def spy(data):
        import threading

        seen.append(threading.current_thread() is threading.main_thread())
        return real(data)

    monkeypatch.setattr(attachments, "extract_pdf_text", spy)
    ana = await make_user()
    file_id = await make_file(ana, make_pdf(["fora do laco"]), "application/pdf")
    assert (await load(ana, [file_id])).pdf_text == "fora do laco"
    assert await _material_text(ana, file_id) == "fora do laco"
    assert seen == [False, False]
