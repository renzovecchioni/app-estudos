"""Anexos de uma mensagem do Tutor: imagens (ate 3) e um PDF, sempre do proprio usuario.

O tipo vem do mime GRAVADO no upload (assinatura dos bytes), nunca do nome nem do que o cliente
declarou. Esta camada so le e valida; quem grava `ai_message_files` e a rota do Tutor, na mesma
transacao da mensagem. Nenhum conteudo (bytes, texto extraido, nome) vai para log.

Limites conhecidos da leitura de PDF (o pypdf é Python puro e disputa o GIL):
- O prazo (`PDF_TIME_BUDGET_SECONDS`) só é conferido entre as páginas. O custo de UMA página é
  limitado pelo próprio pypdf (medido em até ~3,6 s; fluxos acima de ~8 MB descomprimidos são
  recusados em ~2 s), então o total fica em torno de prazo + uma página.
- Não há isolamento por processo nem `rlimit` de memória, por decisão. Se o app abrir ao público,
  revisitar com a extração em processo isolado.
- No máximo `PDF_MAX_CONCURRENT` extrações ao mesmo tempo, em threads de um executor dedicado, e
  `PDF_MAX_PENDING` contando as que esperam: acima disso o pedido é recusado (`busy`, 503).

Ler e extrair pode levar segundos: quem está em uma rota usa `check_attachments`, encerra a
transação e só então chama `read_attachments`, para não prender uma conexão do pool.
"""

import asyncio
import io
import logging
import re
import threading
import time
import warnings
from collections.abc import Iterator, Sequence
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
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

# O pypdf escreve trechos do arquivo em mensagens de aviso (nome de encoding, linha quebrada...).
# Nada disso pode chegar a log nem a stderr: o logger fica mudo e isolado da raiz, entao nem um
# `logging.basicConfig` posterior (o worker o chama) o reativa.
_pypdf_log = logging.getLogger("pypdf")
_pypdf_log.addHandler(logging.NullHandler())
_pypdf_log.propagate = False
_pypdf_log.setLevel(logging.CRITICAL + 1)

MAX_IMAGES = 3
MAX_PDFS = 1
MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_PDF_BYTES = 10 * 1024 * 1024  # o teto do upload (`files.service.MAX_UPLOAD_BYTES`)
MAX_PDF_PAGES = 30
MAX_PDF_CHARS = 20_000
# Tempo total (relogio de parede) para ler um PDF: o pypdf e Python puro e um arquivo pequeno
# pode custar minutos (paginas dividindo um conteudo enorme so de espacos). Estourou: `unreadable`.
PDF_TIME_BUDGET_SECONDS = 10.0
# Extracoes simultaneas por processo: PDFs hostis nao ocupam as threads do executor padrao.
PDF_MAX_CONCURRENT = 2
# Extracoes rodando + na fila, por processo. Acima disto a nova e recusada em vez de esperar.
PDF_MAX_PENDING = 8
BUSY_RETRY_AFTER_SECONDS = 5
_clock = time.monotonic  # trocavel nos testes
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
    "busy": "Há muitos PDFs sendo lidos agora. Tente novamente em alguns instantes.",
}


class AttachmentError(Exception):
    """PDF que nao serve de anexo, ou fila de leitura cheia (`busy`, passageiro). `code` esta em
    `ATTACHMENT_MESSAGES`."""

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
# Controles (menos \t e \n) e surrogates soltos, que quebram a codificacao em UTF-8 depois.
_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f\ud800-\udfff]")


def _normalize(raw: str) -> str:
    text = raw.replace("\r\n", "\n").replace("\r", "\n")
    text = _CONTROL.sub("", text)
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r" ?\n ?", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


_warn_lock = threading.Lock()
_warn_users = 0
_warn_ctx: "warnings.catch_warnings | None" = None


@contextmanager
def _quiet_warnings() -> Iterator[None]:
    """Silencia `warnings` do pypdf durante a leitura. `catch_warnings` mexe em estado global e
    nao e seguro com threads sobrepostas (a que sai primeiro restauraria os filtros da que ainda
    esta dentro), entao so a primeira entrada o abre e so a ultima saida o fecha."""
    global _warn_users, _warn_ctx
    with _warn_lock:
        if _warn_users == 0:
            _warn_ctx = warnings.catch_warnings()
            _warn_ctx.__enter__()
            warnings.simplefilter("ignore")
        _warn_users += 1
    try:
        yield
    finally:
        with _warn_lock:
            _warn_users -= 1
            if _warn_users == 0 and _warn_ctx is not None:
                _warn_ctx.__exit__(None, None, None)
                _warn_ctx = None


def extract_pdf_text(data: bytes) -> tuple[str, bool]:
    """`(texto, cortado)`; levanta `AttachmentError`. Pura e sincrona (CPU): quem chama dentro
    de uma rota usa `asyncio.to_thread`. A leitura para assim que o texto passa do limite, mas as
    paginas sao sempre contadas antes (o limite de 30 vale mesmo com muito texto). O tempo total
    e limitado por `PDF_TIME_BUDGET_SECONDS` (conferido antes e depois de cada pagina)."""
    deadline = _clock() + PDF_TIME_BUDGET_SECONDS
    try:
        with _quiet_warnings():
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
                if _clock() > deadline:
                    raise AttachmentError("unreadable")
                part = _normalize(page.extract_text() or "")
                if _clock() > deadline:
                    raise AttachmentError("unreadable")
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


# Executor so da extracao de PDF: o limite vale para THREADS reais. Um semaforo preso a corrotina
# nao serve, porque cancelar o pedido libera a vaga mas a thread segue ate o prazo; aqui a fila
# fica no executor e nunca ha mais de `PDF_MAX_CONCURRENT` threads lendo PDF. Threads sao criadas
# sob demanda, e o executor serve a qualquer laco de eventos.
_executor = ThreadPoolExecutor(max_workers=PDF_MAX_CONCURRENT, thread_name_prefix="pdf-extract")


_pending = 0
_pending_lock = threading.Lock()


def _release_slot(_future: object) -> None:
    global _pending
    with _pending_lock:
        _pending -= 1


async def _extract(data: bytes) -> tuple[str, bool]:
    """Extrai em uma thread; `AttachmentError("busy")`, sem enfileirar, se a fila esta cheia.

    A vaga acompanha o trabalho no executor, nao a corrotina: um pedido cancelado so a devolve
    quando a thread termina (ou na hora, se ainda estava na fila).
    """
    global _pending
    with _pending_lock:
        if _pending >= PDF_MAX_PENDING:
            raise AttachmentError("busy")
        _pending += 1
    try:
        future = _executor.submit(extract_pdf_text, data)
    except BaseException:
        _release_slot(None)
        raise
    future.add_done_callback(_release_slot)
    return await asyncio.wrap_future(future)


async def material_pdf_text(session: AsyncSession, storage: Storage, file: File) -> str | None:
    """Texto de um PDF da biblioteca para o `build_context(pdf_text=...)` (use com
    `functools.partial(material_pdf_text, session, storage)`). Devolve `None` se o PDF nao serve
    (cifrado, escaneado, longo demais, corrompido, sem os bytes): ele so nao entra no contexto.
    Fila cheia nao e defeito do PDF: levanta `AttachmentError("busy")` para o chamador tentar
    depois (`attachment_http` o traduz para 503), em vez de responder sem o material.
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
        if exc.code == "busy":
            raise
        log.info("pdf da biblioteca fora do contexto: file=%s code=%s", file.id, exc.code)
        return None
    except Exception:
        log.warning("pdf da biblioteca nao pode ser lido: file=%s", file.id)
        return None
    return text


# --- carregamento ---------------------------------------------------------------------------
def _unprocessable(detail: str | dict) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail)


def attachment_http(exc: AttachmentError) -> HTTPException:
    detail = {"code": exc.code, "message": ATTACHMENT_MESSAGES[exc.code]}
    if exc.code == "busy":
        return HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            detail,
            headers={"Retry-After": str(BUSY_RETRY_AFTER_SECONDS)},
        )
    return _unprocessable(detail)


async def _read(storage: Storage, record: File) -> bytes:
    try:
        return await storage.get(record.storage_key)
    except FileNotFoundError:
        log.warning("bytes ausentes no storage: file=%s", record.id)
        raise HTTPException(status.HTTP_404_NOT_FOUND, FILE_NOT_FOUND) from None


async def check_attachments(
    session: AsyncSession, user: User, file_ids: Sequence[UUID], *, lock: bool
) -> list[File]:
    """So as checagens no banco, sem ler os bytes. Devolve os arquivos na ordem recebida. 404
    (alheio ou inexistente), 409 (ja usado), 422 (tipo, tamanho ou quantidade).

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
    return files


async def read_attachments(storage: Storage, files: Sequence[File]) -> LoadedAttachments:
    """Le os bytes e extrai o PDF dos arquivos de `check_attachments`. Nao usa o banco. 404
    (bytes ausentes), 422 (PDF invalido), 503 (fila de leitura cheia)."""
    images: list[LLMBlock] = []
    for record in (f for f in files if f.mime in IMAGE_MIMES):
        data = await _read(storage, record)
        if len(data) > MAX_IMAGE_BYTES:  # o tamanho gravado nao bate com os bytes
            raise _unprocessable(IMAGE_TOO_BIG)
        images.append(LLMBlock(kind="image", text=None, mime=record.mime, data=data))

    pdf_text: str | None = None
    pdf_truncated = False
    for record in (f for f in files if f.mime == PDF_MIME):
        data = await _read(storage, record)
        try:
            if len(data) > MAX_PDF_BYTES:
                raise AttachmentError("unreadable")
            pdf_text, pdf_truncated = await _extract(data)
        except AttachmentError as exc:
            raise attachment_http(exc) from None
    return LoadedAttachments(images, pdf_text, pdf_truncated, list(files))


async def load_attachments(
    session: AsyncSession,
    storage: Storage,
    user: User,
    file_ids: Sequence[UUID],
    *,
    lock: bool,
) -> LoadedAttachments:
    """`check_attachments` + `read_attachments` na mesma transacao. Segura a conexao (e, com
    `lock=True`, as travas) durante a leitura: rotas usam as duas etapas em separado."""
    return await read_attachments(
        storage, await check_attachments(session, user, file_ids, lock=lock)
    )
