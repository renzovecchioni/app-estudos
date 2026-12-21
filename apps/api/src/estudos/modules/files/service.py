"""Upload validado por conteudo: o tipo vem da assinatura dos bytes, nunca do cliente."""

import hashlib
from uuid import UUID, uuid4

from fastapi import HTTPException, UploadFile, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.storage import Storage
from estudos.modules.files.models import File
from estudos.modules.materials.models import Material
from estudos.modules.users.models import User

MAX_UPLOAD_BYTES = 10 * 1024 * 1024
# Arquivos enviados que ainda nao viraram material. O fluxo normal anexa logo apos o envio;
# so falhas e abuso acumulam, e nao ha DELETE /files nem varredura (ADR 0006).
MAX_UNATTACHED = 20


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


async def read_upload(upload: UploadFile) -> bytes:
    """Le no maximo `MAX_UPLOAD_BYTES + 1` bytes do arquivo.

    O parser multipart ja gravou o corpo em arquivo temporario: o teto do corpo da requisicao
    inteira e responsabilidade do proxy reverso (documentado no ADR 0006).
    """
    data = await upload.read(MAX_UPLOAD_BYTES + 1)
    if not data:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Arquivo vazio")
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status.HTTP_413_CONTENT_TOO_LARGE,
            f"Arquivo acima de {MAX_UPLOAD_BYTES // (1024 * 1024)} MiB",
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
    # Serializa os envios do mesmo usuario ate o commit: sem isto, envios simultaneos leem a
    # mesma contagem e passam todos da cota. O lock consultivo nao bloqueia outras escritas.
    await session.execute(
        select(func.pg_advisory_xact_lock(func.hashtextextended(str(user.id), 0)))
    )
    unattached = await session.scalar(
        select(func.count())
        .select_from(File)
        .where(
            File.owner_id == user.id,
            ~select(Material.id).where(Material.file_id == File.id).exists(),
        )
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


async def get_owned_file(session: AsyncSession, user: User, file_id: UUID) -> File:
    record = await session.get(File, file_id)
    if record is None or record.owner_id != user.id:
        # 404 tambem para arquivo de outro usuario: nao revela que existe.
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Arquivo nao encontrado")
    return record
