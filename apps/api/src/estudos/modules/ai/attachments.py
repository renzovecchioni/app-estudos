"""Anexos de uma mensagem do Tutor: imagens (ate 3) e um PDF, sempre do proprio usuario.

O tipo vem do mime GRAVADO no upload (assinatura dos bytes), nunca do nome nem do que o cliente
declarou. Esta camada so le e valida; quem grava `ai_message_files` e a rota do Tutor, na mesma
transacao da mensagem. Nenhum conteudo (bytes, texto extraido, nome) vai para log.
"""

import asyncio
import io
import logging
import re
from collections.abc import Sequence
from dataclasses import dataclass
from uuid import UUID

from fastapi import HTTPException, status
from pypdf import PdfReader
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.storage import Storage
from estudos.modules.ai.providers.base import LLMBlock
from estudos.modules.files.models import File
from estudos.modules.files.service import FILE_IN_USE, FILE_NOT_FOUND, get_owned_file, in_use
from estudos.modules.users.models import User

log = logging.getLogger(__name__)

MAX_IMAGES = 3
MAX_PDFS = 1
MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_PDF_BYTES = 10 * 1024 * 1024  # o teto do upload (`files.service.MAX_UPLOAD_BYTES`)
MAX_PDF_PAGES = 30
MAX_PDF_CHARS = 20_000
IMAGE_MIMES = frozenset({"image/png", "image/jpeg", "image/webp"})
PDF_MIME = "application/pdf"

IMAGE_TOO_BIG = "imagem grande demais para análise"
UNSUPPORTED_TYPE = "tipo de anexo não aceito (use PNG, JPEG, WebP ou PDF)"
TOO_MANY = f"no máximo {MAX_IMAGES} imagens e {MAX_PDFS} PDF por mensagem"

# `code` -> mensagem fixa para o aluno. Nunca inclui conteudo do arquivo.
ATTACHMENT_MESSAGES = {
    "encrypted": "O PDF está protegido por senha. Envie uma versão sem senha.",
    "empty": "O PDF não tem páginas.",
    "no_text": "O PDF não tem texto selecionável (talvez seja um documento escaneado).",
    "too_many_pages": f"O PDF tem mais de {MAX_PDF_PAGES} páginas.",
    "unreadable": "Não foi possível ler o PDF. O arquivo pode estar corrompido.",
}


class AttachmentError(Exception):
    """PDF que nao serve de anexo; `code` esta em `ATTACHMENT_MESSAGES`."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass
class LoadedAttachments:
    images: list[LLMBlock]
    pdf_text: str | None
    pdf_truncated: bool
    files: list[File]  # todos os anexos, na ordem recebida (para gravar `ai_message_files`)


# --- PDF ------------------------------------------------------------------------------------
_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")  # tudo menos \t e \n


def _normalize(raw: str) -> str:
    text = raw.replace("\r\n", "\n").replace("\r", "\n")
    text = _CONTROL.sub("", text)
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r" ?\n ?", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def extract_pdf_text(data: bytes) -> tuple[str, bool]:
    """`(texto, cortado)`; levanta `AttachmentError`. Pura e sincrona (CPU): quem chama dentro
    de uma rota usa `asyncio.to_thread`. A leitura para assim que o texto passa do limite, mas as
    paginas sao sempre contadas antes (o limite de 30 vale mesmo com muito texto)."""
    try:
        reader = PdfReader(io.BytesIO(data), strict=False)
        if reader.is_encrypted:  # sem tentar a senha vazia: cifrado e recusado
            raise AttachmentError("encrypted")
        pages = reader.pages
        count = len(pages)
        if count == 0:
            raise AttachmentError("empty")
        if count > MAX_PDF_PAGES:
            raise AttachmentError("too_many_pages")
        parts: list[str] = []
        total = 0
        for page in pages:
            part = _normalize(page.extract_text() or "")
            if not part:
                continue
            parts.append(part)
            total += len(part) + (1 if len(parts) > 1 else 0)
            if total > MAX_PDF_CHARS:
                break
    except AttachmentError:
        raise
    except Exception:  # arquivo malformado, recursao, etc.: nunca vira 500
        raise AttachmentError("unreadable") from None
    text = "\n".join(parts)
    if not text:
        raise AttachmentError("no_text")
    if len(text) > MAX_PDF_CHARS:
        return text[:MAX_PDF_CHARS], True
    return text, False


async def _extract(data: bytes) -> tuple[str, bool]:
    return await asyncio.to_thread(extract_pdf_text, data)


async def material_pdf_text(session: AsyncSession, storage: Storage, file: File) -> str | None:
    """Texto de um PDF da biblioteca para o `build_context(pdf_text=...)` (use com
    `functools.partial(material_pdf_text, session, storage)`). Devolve `None` em QUALQUER falha
    (cifrado, escaneado, longo demais, corrompido, sem os bytes): o PDF so nao entra no contexto.
    O chamador ja garantiu que o arquivo e do usuario; `session` fica na assinatura para o
    mesmo formato dos demais carregadores."""
    if file.mime != PDF_MIME:
        return None
    try:
        data = await storage.get(file.storage_key)
        if len(data) > MAX_PDF_BYTES:
            return None
        text, _truncated = await _extract(data)
    except AttachmentError as exc:
        log.info("pdf da biblioteca fora do contexto: file=%s code=%s", file.id, exc.code)
        return None
    except Exception:
        log.warning("pdf da biblioteca nao pode ser lido: file=%s", file.id)
        return None
    return text


# --- carregamento ---------------------------------------------------------------------------
def _unprocessable(detail: str | dict) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail)


def _attachment_http(exc: AttachmentError) -> HTTPException:
    return _unprocessable({"code": exc.code, "message": ATTACHMENT_MESSAGES[exc.code]})


async def _read(storage: Storage, record: File) -> bytes:
    try:
        return await storage.get(record.storage_key)
    except FileNotFoundError:
        log.warning("bytes ausentes no storage: file=%s", record.id)
        raise HTTPException(status.HTTP_404_NOT_FOUND, FILE_NOT_FOUND) from None


async def load_attachments(
    session: AsyncSession,
    storage: Storage,
    user: User,
    file_ids: Sequence[UUID],
    *,
    lock: bool,
) -> LoadedAttachments:
    """Valida e le os anexos. 404 (alheio ou inexistente), 409 (ja usado), 422 (tipo, tamanho,
    quantidade ou PDF invalido).

    Com `lock=True` cada arquivo e travado (`FOR UPDATE`) ANTES de conferir `in_use`, e a trava
    dura ate o fim da transacao de quem chamou: so assim dois envios simultaneos do mesmo arquivo
    nao passam juntos. As travas seguem a ordem dos ids (nao a recebida) para nao dar impasse.
    Ids repetidos valem uma vez. Nao grava nada.
    """
    ids = list(dict.fromkeys(file_ids))
    if len(ids) > MAX_IMAGES + MAX_PDFS:
        raise _unprocessable(TOO_MANY)

    by_id: dict[UUID, File] = {}
    for file_id in sorted(ids):
        by_id[file_id] = await get_owned_file(session, user, file_id, lock=lock)
    files = [by_id[file_id] for file_id in ids]

    for record in files:
        if await session.scalar(select(File.id).where(File.id == record.id, in_use())):
            raise HTTPException(status.HTTP_409_CONFLICT, FILE_IN_USE)

    image_files = [f for f in files if f.mime in IMAGE_MIMES]
    pdf_files = [f for f in files if f.mime == PDF_MIME]
    if len(image_files) + len(pdf_files) != len(files):
        raise _unprocessable(UNSUPPORTED_TYPE)
    if len(image_files) > MAX_IMAGES or len(pdf_files) > MAX_PDFS:
        raise _unprocessable(TOO_MANY)
    if any(f.size_bytes > MAX_IMAGE_BYTES for f in image_files):
        raise _unprocessable(IMAGE_TOO_BIG)

    images: list[LLMBlock] = []
    for record in image_files:
        data = await _read(storage, record)
        if len(data) > MAX_IMAGE_BYTES:  # o tamanho gravado nao bate com os bytes
            raise _unprocessable(IMAGE_TOO_BIG)
        images.append(LLMBlock(kind="image", text=None, mime=record.mime, data=data))

    pdf_text: str | None = None
    pdf_truncated = False
    for record in pdf_files:
        data = await _read(storage, record)
        try:
            if len(data) > MAX_PDF_BYTES:
                raise AttachmentError("unreadable")
            pdf_text, pdf_truncated = await _extract(data)
        except AttachmentError as exc:
            raise _attachment_http(exc) from None
    return LoadedAttachments(images, pdf_text, pdf_truncated, files)
