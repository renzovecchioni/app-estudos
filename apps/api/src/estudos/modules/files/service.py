"""Upload validado por conteudo: o tipo vem da assinatura dos bytes, nunca do cliente."""

import asyncio
import hashlib
import logging
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta
from uuid import UUID, uuid4

from fastapi import HTTPException, UploadFile, status
from sqlalchemy import delete, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.imagemeta import InvalidImage, strip_image_metadata
from estudos.core.storage import Storage
from estudos.modules.ai.models import AiMessageFile, Recording
from estudos.modules.communities.models import Community, Message, MessageAttachment
from estudos.modules.communities.visibility import readable_messages, visible_communities
from estudos.modules.files.models import File
from estudos.modules.materials.models import Material
from estudos.modules.profiles.service import can_see_profile
from estudos.modules.social.models import Post, PostAttachment
from estudos.modules.social.visibility import visible_posts
from estudos.modules.users.models import User

log = logging.getLogger(__name__)

MAX_UPLOAD_BYTES = 10 * 1024 * 1024
MAX_AUDIO_BYTES = 40 * 1024 * 1024  # só no envio do áudio de uma gravação de aula
# Arquivos enviados que ainda nao foram usados. O fluxo normal usa logo apos o envio;
# so falhas e abuso acumulam; o dono libera o que nao usa com `DELETE /files/{id}`.
MAX_UNATTACHED = 20
# Rascunho (post, Tutor, mensagem) guarda arquivo enviado e ainda sem uso: so o que passou deste
# prazo sai na varredura.
UNUSED_FILE_TTL = timedelta(hours=24)
SWEEP_BATCH = 100
FILE_NOT_FOUND = "Arquivo nao encontrado"
FILE_IN_USE = "Arquivo em uso"


def in_use():
    """Arquivo "usado" (fora da cota de nao usados): anexo de material, foto de perfil,
    anexo de post ou de mensagem, imagem de comunidade, anexo de mensagem do Tutor ou audio de
    gravacao (o que foi apagado continua contando).
    Tambem e o criterio para recusar um segundo uso do mesmo arquivo (409).

    Todo novo lugar que referencia `files.id` entra neste `or_` (um teste compara com as FKs) e
    trava o arquivo antes de referencia-lo: a varredura apaga o que nao aparece aqui.
    """
    return or_(
        select(Material.id).where(Material.file_id == File.id).exists(),
        select(User.id).where(User.avatar_file_id == File.id).exists(),
        select(PostAttachment.post_id).where(PostAttachment.file_id == File.id).exists(),
        select(Community.id).where(Community.image_file_id == File.id).exists(),
        select(MessageAttachment.message_id).where(MessageAttachment.file_id == File.id).exists(),
        select(AiMessageFile.message_id).where(AiMessageFile.file_id == File.id).exists(),
        select(Recording.id).where(Recording.audio_file_id == File.id).exists(),
    )


def sniff(data: bytes) -> tuple[str, str] | None:
    """`(mime, extensao)` pela assinatura, ou `None` se o tipo nao e aceito."""
    if data.startswith(b"%PDF-"):
        return "application/pdf", "pdf"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png", "png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg", "jpg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp", "webp"
    return None


_AUDIO_HEADER = 12  # menor que isto nenhum formato aceito tem cabeçalho completo
# Imagens usam o mesmo contêiner (`ftyp`) do m4a.
_IMAGE_BRANDS = {b"heic", b"heix", b"heim", b"heis", b"hevc", b"hevx", b"mif1", b"msf1"} | {
    b"avif",
    b"avis",
}


def _is_mp3(data: bytes) -> bool:
    if data[:3] == b"ID3":
        return data[3] in (2, 3, 4)  # versão da tag: distingue de um texto que começa com "ID3"
    # Quadro MPEG: sincronismo, camada III (0 seria AAC/ADTS) e taxas que não são as reservadas.
    return (
        data[0] == 0xFF
        and data[1] & 0xF0 == 0xF0
        and data[1] & 0x06 == 0x02
        and data[2] & 0xF0 != 0xF0
        and data[2] & 0x0C != 0x0C
    )


def sniff_audio(data: bytes) -> tuple[str, str] | None:
    """`(mime, extensão)` do áudio pela assinatura, ou `None` se o tipo não é aceito."""
    if len(data) < _AUDIO_HEADER:
        return None
    if data[4:8] == b"ftyp" and data[8:12] not in _IMAGE_BRANDS:
        return "audio/mp4", "m4a"
    if data[:4] == b"\x1aE\xdf\xa3":
        return "audio/webm", "webm"
    if data[:4] == b"OggS":
        return "audio/ogg", "ogg"
    if data[:4] == b"RIFF" and data[8:12] == b"WAVE":
        return "audio/wav", "wav"
    if _is_mp3(data):
        return "audio/mpeg", "mp3"
    return None


async def read_upload(upload: UploadFile, limit: int | None = None) -> bytes:
    """Le no maximo `limit + 1` bytes do arquivo (`limit` padrão: `MAX_UPLOAD_BYTES`).

    O parser multipart ja gravou o corpo em arquivo temporario: o teto do corpo da requisicao
    inteira e responsabilidade do proxy reverso (documentado no ADR 0006).
    """
    if limit is None:
        limit = MAX_UPLOAD_BYTES
    data = await upload.read(limit + 1)
    if not data:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Arquivo vazio")
    if len(data) > limit:
        raise HTTPException(
            status.HTTP_413_CONTENT_TOO_LARGE,
            f"Arquivo acima de {limit // (1024 * 1024)} MiB",
        )
    return data


async def store_upload(session: AsyncSession, storage: Storage, user: User, data: bytes) -> File:
    kind = sniff(data)
    if kind is None:
        raise HTTPException(
            status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            "Tipo de arquivo nao aceito (use PDF, PNG, JPG ou WEBP)",
        )
    mime, ext = kind
    # Toda imagem passa por aqui (biblioteca, foto de perfil, anexos; `store_audio` so aceita
    # audio) e perde EXIF/GPS ANTES de `size` e `sha256`. PDF nao e limpo (limite conhecido).
    if mime.startswith("image/"):
        try:
            data = strip_image_metadata(data, mime)
        except InvalidImage:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Imagem invalida") from None
    # Serializa os envios do mesmo usuario ate o commit: sem isto, envios simultaneos leem a
    # mesma contagem e passam todos da cota. O lock consultivo nao bloqueia outras escritas.
    await session.execute(
        select(func.pg_advisory_xact_lock(func.hashtextextended(str(user.id), 0)))
    )
    unattached = await session.scalar(
        select(func.count()).select_from(File).where(File.owner_id == user.id, ~in_use())
    )
    if unattached >= MAX_UNATTACHED:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "Muitos arquivos enviados e ainda nao usados. Use-os em um material antes.",
        )
    key = f"{user.id}/{uuid4()}.{ext}"
    await storage.put(key, data)
    record = File(
        owner_id=user.id,
        storage_key=key,
        mime=mime,
        size_bytes=len(data),
        sha256=hashlib.sha256(data).hexdigest(),
    )
    session.add(record)
    try:
        await session.commit()
    except Exception:
        await storage.delete(key)  # nao deixa bytes sem linha de metadados
        raise
    return record


async def discard_bytes(storage: Storage, key: str) -> None:
    """Apaga os bytes sem nunca levantar erro: quem chama já decidiu o resultado."""
    try:
        await storage.delete(key)
    except Exception as exc:  # bytes órfãos: limite conhecido do ADR 0006
        log.error("nao foi possivel apagar os bytes de %s: %s", key, type(exc).__name__)


async def store_audio(session: AsyncSession, storage: Storage, user: User, data: bytes) -> File:
    """Grava os bytes e a linha do áudio, SEM commit.

    Quem chama vincula o arquivo na mesma transação (por isso ele não conta nos não usados) e, se
    ela não for confirmada, apaga os bytes com `discard_bytes`.
    """
    kind = sniff_audio(data)
    if kind is None:
        raise HTTPException(
            status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            "Tipo de áudio não aceito (use M4A, WEBM, OGG, WAV ou MP3)",
        )
    mime, ext = kind
    digest = await asyncio.to_thread(hashlib.sha256, data)  # até 40 MiB: fora do event loop
    record = File(
        owner_id=user.id,
        storage_key=f"{user.id}/{uuid4()}.{ext}",
        mime=mime,
        size_bytes=len(data),
        sha256=digest.hexdigest(),
    )
    try:
        await storage.put(record.storage_key, data)
        session.add(record)
        await session.flush()
    except BaseException:  # inclui cancelamento: nem escrita parcial fica
        await discard_bytes(storage, record.storage_key)
        raise
    return record


async def get_owned_file(
    session: AsyncSession, user: User, file_id: UUID, *, lock: bool = False
) -> File:
    """Arquivo do proprio usuario (404 se nao existe ou e de outro). `lock` trava a linha
    (`FOR UPDATE`) ate o fim da transacao: use quando vai passar a REFERENCIAR o arquivo, para
    nao correr contra `delete_unused_file`."""
    record = await session.get(File, file_id, with_for_update=lock)
    if record is None or record.owner_id != user.id:
        # 404 tambem para arquivo de outro usuario: nao revela que existe.
        raise HTTPException(status.HTTP_404_NOT_FOUND, FILE_NOT_FOUND)
    return record


async def delete_unused_file(
    session: AsyncSession, storage: Storage, user: User, file_id: UUID
) -> None:
    """Apaga um arquivo do proprio usuario que nada usa (`in_use`).

    Quem passa a referenciar o arquivo (post, material, foto, comunidade, mensagem) trava a mesma
    linha com `FOR UPDATE` antes de checar `in_use`, entao so um dos dois vence. Os bytes saem
    depois do commit e sao best-effort: se falharem, ficam orfaos (limite conhecido do ADR 0006),
    mas o arquivo ja saiu do banco e da cota de nao usados.
    """
    record = await session.scalar(
        select(File).where(File.id == file_id, File.owner_id == user.id).with_for_update()
    )
    if record is None:  # inexistente, de outro usuario ou apagado agora por outra requisicao
        raise HTTPException(status.HTTP_404_NOT_FOUND, FILE_NOT_FOUND)
    if await session.scalar(select(File.id).where(File.id == record.id, in_use())):
        raise HTTPException(status.HTTP_409_CONFLICT, FILE_IN_USE)
    key = record.storage_key
    await session.delete(record)
    try:
        await session.commit()
    except IntegrityError:  # uma FK ainda aponta para o arquivo: ele esta em uso
        await session.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, FILE_IN_USE) from None
    try:
        await storage.delete(key)
    except Exception:  # a exclusao ja valeu; bytes orfaos ficam para uma limpeza futura
        log.exception("nao foi possivel apagar os bytes de %s", key)


async def sweep_unused_files(
    session_factory: Callable[[], AsyncSession], storage: Storage, now: datetime
) -> int:
    """Apaga os arquivos de todos os usuarios que ninguem usa e que foram enviados ha mais de
    `UNUSED_FILE_TTL`. Uma transacao por lote; devolve quantos sairam do banco.

    A busca pula o que outra transacao travou, e o uso e conferido DE NOVO em outro comando, ja
    com a trava: a busca le um snapshot anterior a ela e nao ve o uso confirmado nesse intervalo
    (e uma FK com CASCADE ou SET NULL desfaria a referencia sem erro). Depois da trava ninguem
    passa a usar o arquivo. Os bytes saem depois do commit, por melhor esforco.
    """
    removed = 0
    last_id: UUID | None = None
    while True:
        unused = select(File.id).where(File.created_at < now - UNUSED_FILE_TTL, ~in_use())
        if last_id is not None:  # sempre avanca, mesmo que nada do lote anterior tenha saido
            unused = unused.where(File.id > last_id)
        unused = unused.order_by(File.id).limit(SWEEP_BATCH).with_for_update(skip_locked=True)
        async with session_factory() as session:
            ids = list(await session.scalars(unused))
            if not ids:
                return removed
            keys = list(
                await session.scalars(
                    delete(File)
                    .where(File.id.in_(ids), ~in_use())
                    .returning(File.storage_key)
                    .execution_options(synchronize_session=False)
                )
            )
            await session.commit()
        for key in keys:
            await discard_bytes(storage, key)
        removed += len(keys)
        last_id = ids[-1]


async def _is_visible_avatar(session: AsyncSession, viewer: User, record: File) -> bool:
    """Foto de perfil ATUAL do dono, e o visitante pode ver o perfil dele."""
    owner = await session.scalar(
        select(User).where(User.id == record.owner_id, User.avatar_file_id == record.id)
    )
    return owner is not None and await can_see_profile(session, viewer, owner)


async def _is_visible_post_attachment(session: AsyncSession, viewer: User, record: File) -> bool:
    """Anexo de um post que o visitante pode ver (a mesma `visible_posts` da leitura): post
    apagado, oculto, de perfil privado, sem audiencia ou com bloqueio nao libera o arquivo."""
    found = await session.scalar(
        select(PostAttachment.post_id)
        .join(Post, Post.id == PostAttachment.post_id)
        .where(PostAttachment.file_id == record.id, visible_posts(viewer))
    )
    return found is not None


async def _is_visible_community_image(session: AsyncSession, viewer: User, record: File) -> bool:
    """Imagem ATUAL de uma comunidade que o visitante pode ver (`visible_communities`)."""
    found = await session.scalar(
        select(Community.id).where(
            Community.image_file_id == record.id, visible_communities(viewer)
        )
    )
    return found is not None


async def _is_readable_message_attachment(
    session: AsyncSession, viewer: User, record: File
) -> bool:
    """Anexo de uma mensagem que o visitante le (`readable_messages`): quem saiu, foi removido ou
    banido, e mensagem apagada, oculta ou de bloqueado, nao libera o arquivo."""
    found = await session.scalar(
        select(MessageAttachment.message_id)
        .join(Message, Message.id == MessageAttachment.message_id)
        .where(MessageAttachment.file_id == record.id, readable_messages(viewer))
    )
    return found is not None


# Cada regra da acesso a quem NAO e dono; basta uma. Novos casos entram nesta tupla, sem mudar
# `get_readable_file`.
_READ_GRANTS: tuple[Callable[[AsyncSession, User, File], Awaitable[bool]], ...] = (
    _is_visible_avatar,
    _is_visible_post_attachment,
    _is_visible_community_image,
    _is_readable_message_attachment,
)


async def get_readable_file(session: AsyncSession, viewer: User, file_id: UUID) -> File:
    """Arquivo que o visitante pode ler: o proprio ou um liberado por `_READ_GRANTS`.

    Em qualquer recusa responde 404 com a mesma mensagem (nunca 403): nao revela que existe.
    """
    record = await session.get(File, file_id)
    if record is not None:
        if record.owner_id == viewer.id:
            return record
        for grant in _READ_GRANTS:
            if await grant(session, viewer, record):
                return record
    raise HTTPException(status.HTTP_404_NOT_FOUND, FILE_NOT_FOUND)
