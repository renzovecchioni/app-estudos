"""Salvar um post na biblioteca de uma materia (copia para `materials`, privada ao usuario).

Diferente do marcador "Salvos": aqui o conteudo e COPIADO. Cada anexo vira um material com um
arquivo novo do usuario (bytes copiados no storage com chave nova); post sem anexo vira uma
nota. Apagar o post ou o arquivo original depois nao afeta a copia.

Tudo ou nada: os arquivos e materiais entram numa unica transacao, e qualquer falha (storage,
imagem invalida, corrida do indice unico) desfaz o banco e apaga do storage as chaves que esta
requisicao gravou.
"""

import hashlib
import logging
from uuid import UUID, uuid4

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.imagemeta import InvalidImage, strip_image_metadata
from estudos.core.storage import Storage
from estudos.modules.files.models import File
from estudos.modules.materials.models import Material
from estudos.modules.social.models import Post, PostAnswer, PostAttachment
from estudos.modules.social.service import question_view
from estudos.modules.social.visibility import get_visible_post
from estudos.modules.subjects.service import get_visible_subject
from estudos.modules.users.models import User

log = logging.getLogger(__name__)

ALREADY_SAVED = "Este post ja esta nesta materia"
TITLE_MAX = 200  # tamanho da coluna `materials.title`
_LETTERS = "ABCDEF"  # no maximo 6 alternativas


def _note_text(post: Post, *, reveal: bool) -> str | None:
    """Texto do material: corpo do post e, em post de questao, enunciado e alternativas.

    Gabarito e explicacao so entram com `reveal` (autor ou quem ja respondeu): a mesma regra
    de `question_view` na leitura do post.
    """
    parts = [post.body] if post.body else []
    view = question_view(post.question, reveal=reveal, my_answer=None)
    if post.kind == "question" and view is not None:
        lines = [f"Questao: {view['statement']}"]
        choices = view["choices"] or []
        lines += [f"{_LETTERS[i]}) {choice}" for i, choice in enumerate(choices)]
        if view["correct_index"] is not None:
            i = view["correct_index"]
            lines.append(f"Resposta: {_LETTERS[i]}) {choices[i]}")
        if view["explanation"]:
            lines.append(f"Explicacao: {view['explanation']}")
        parts.append("\n".join(lines))
    text = "\n\n".join(parts).strip()
    return text or post.title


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


async def save_to_subject(
    session: AsyncSession, storage: Storage, viewer: User, post_id: UUID, subject_id: UUID
) -> list[Material]:
    # Ordem fixa: o post primeiro (404 sem revelar nada da materia), depois a materia.
    post = await get_visible_post(session, viewer, post_id)
    await get_visible_subject(session, viewer, subject_id)
    already = await session.scalar(
        select(Material.id).where(
            Material.user_id == viewer.id,
            Material.source_post_id == post.id,
            Material.subject_id == subject_id,
        )
    )
    if already is not None:  # antes de copiar qualquer byte
        raise HTTPException(status.HTTP_409_CONFLICT, ALREADY_SAVED)

    author = await session.get(User, post.author_id)
    handle = f"@{author.username}" if author.username else None
    title = post.title or (f"Material de {handle}" if handle else "Material de um estudante")
    answered = await session.scalar(
        select(PostAnswer.post_id).where(
            PostAnswer.post_id == post.id, PostAnswer.user_id == viewer.id
        )
    )
    reveal = post.author_id == viewer.id or answered is not None
    text = _note_text(post, reveal=reveal)
    originals = list(
        await session.scalars(
            select(File)
            .join(PostAttachment, PostAttachment.file_id == File.id)
            .where(PostAttachment.post_id == post.id)
            .order_by(PostAttachment.position)
        )
    )
    common = {
        "user_id": viewer.id,
        "subject_id": subject_id,
        "title": title[:TITLE_MAX],
        "body": text,
        "origin": "post",
        "source_post_id": post.id,
        "source_label": handle or "@estudante",
    }

    written: list[str] = []
    try:
        materials = []
        if not originals:
            materials.append(Material(kind="note", source_position=0, **common))
        for position, original in enumerate(originals):
            data = await _copy_bytes(storage, original)
            ext = original.storage_key.rsplit(".", 1)[-1]
            key = f"{viewer.id}/{uuid4()}.{ext}"
            written.append(key)  # antes do put: uma gravacao pela metade tambem e apagada
            await storage.put(key, data)
            copy = File(
                id=uuid4(),  # o material referencia o arquivo antes do flush
                owner_id=viewer.id,
                storage_key=key,
                mime=original.mime,
                size_bytes=len(data),
                sha256=hashlib.sha256(data).hexdigest(),
            )
            session.add(copy)
            kind = "pdf" if original.mime == "application/pdf" else "image"
            materials.append(
                Material(kind=kind, file_id=copy.id, source_position=position, **common)
            )
        session.add_all(materials)
        await session.commit()
    except BaseException as exc:
        try:
            await session.rollback()
        except Exception:
            log.exception("rollback falhou ao salvar o post %s", post_id)
        await _discard(storage, written)
        if isinstance(exc, IntegrityError):
            # Outra requisicao salvou o mesmo post nesta materia ao mesmo tempo.
            raise HTTPException(status.HTTP_409_CONFLICT, ALREADY_SAVED) from None
        if isinstance(exc, InvalidImage):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Imagem invalida") from None
        if isinstance(exc, FileNotFoundError):
            raise HTTPException(
                status.HTTP_409_CONFLICT, "Um dos anexos do post nao esta mais disponivel"
            ) from None
        if isinstance(exc, OSError):
            log.exception("falha no storage ao salvar o post %s", post_id)
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "Nao foi possivel copiar o material agora. Tente de novo.",
            ) from None
        raise
    for material in materials:
        await session.refresh(material)
    return materials
