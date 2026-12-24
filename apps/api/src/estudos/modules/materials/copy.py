"""Copia de anexos da rede (post ou mensagem) para a biblioteca de uma materia.

Cada arquivo vira um material com um arquivo NOVO do usuario (bytes copiados no storage com chave
nova); sem anexo, vira uma nota. Apagar o original depois nao afeta a copia.

Tudo ou nada: os arquivos e materiais entram numa unica transacao, e qualquer falha (storage,
imagem invalida, corrida do indice unico) desfaz o banco e apaga do storage as chaves que esta
requisicao gravou.
"""

import hashlib
import logging
from typing import Any
from uuid import uuid4

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.imagemeta import InvalidImage, strip_image_metadata
from estudos.core.storage import Storage
from estudos.modules.files.models import File
from estudos.modules.materials.models import Material
from estudos.modules.users.models import User

log = logging.getLogger(__name__)


async def _discard(storage: Storage, keys: list[str]) -> None:
    """Compensacao: apaga as chaves gravadas. Nunca levanta (nao mascara o erro original)."""
    for key in keys:
        try:
            await storage.delete(key)
        except Exception:  # bytes orfaos ficam registrados no log para limpeza manual
            log.exception("nao foi possivel apagar a copia %s", key)


async def _copy_bytes(storage: Storage, original: File) -> bytes:
    data = await storage.get(original.storage_key)
    if original.mime.startswith("image/"):
        # Arquivos anteriores a limpeza no upload ainda podem ter EXIF/GPS: limpa de novo.
        data = strip_image_metadata(data, original.mime)
    return data


async def copy_files_to_materials(
    session: AsyncSession,
    storage: Storage,
    viewer: User,
    originals: list[File],
    common: dict[str, Any],
    text_if_none: str | None,
) -> list[Material]:
    """Um material por arquivo de `originals`, na ordem, com os campos `common`; sem arquivos, uma
    nota com `text_if_none`. FAZ O COMMIT. Quem chama ja conferiu as permissoes.

    Desfeito tudo, `IntegrityError` (indice unico: a mesma origem ja foi salva) e
    `FileNotFoundError` (bytes do original sumiram) sobem para quem chama dar a mensagem certa;
    as outras falhas conhecidas ja saem como `HTTPException`.
    """
    owner_id = viewer.id  # o rollback expira `viewer`
    written: list[str] = []
    try:
        materials = []
        if not originals:
            note = {**common, "body": text_if_none}
            materials.append(Material(kind="note", user_id=owner_id, source_position=0, **note))
        for position, original in enumerate(originals):
            data = await _copy_bytes(storage, original)
            ext = original.storage_key.rsplit(".", 1)[-1]
            key = f"{owner_id}/{uuid4()}.{ext}"
            written.append(key)  # antes do put: uma gravacao pela metade tambem e apagada
            await storage.put(key, data)
            copy = File(
                id=uuid4(),  # o material referencia o arquivo antes do flush
                owner_id=owner_id,
                storage_key=key,
                mime=original.mime,
                size_bytes=len(data),
                sha256=hashlib.sha256(data).hexdigest(),
            )
            session.add(copy)
            materials.append(
                Material(
                    kind="pdf" if original.mime == "application/pdf" else "image",
                    user_id=owner_id,
                    file_id=copy.id,
                    source_position=position,
                    **common,
                )
            )
        session.add_all(materials)
        await session.commit()
    except BaseException as exc:
        try:
            await session.rollback()
        except Exception:
            log.exception("rollback falhou ao copiar para a biblioteca de %s", owner_id)
        await _discard(storage, written)
        if isinstance(exc, InvalidImage):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Imagem invalida") from None
        if isinstance(exc, OSError) and not isinstance(exc, FileNotFoundError):
            log.exception("falha no storage ao copiar para a biblioteca de %s", owner_id)
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "Nao foi possivel copiar o material agora. Tente de novo.",
            ) from None
        raise
    # Uma consulta so, seja qual for o numero de anexos (a data vem do banco).
    query = select(Material).where(Material.id.in_([m.id for m in materials]))
    query = query.order_by(Material.source_position).execution_options(populate_existing=True)
    return list(await session.scalars(query))
