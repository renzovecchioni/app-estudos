"""Salvar um post na biblioteca de uma materia (copia para `materials`, privada ao usuario).

Diferente do marcador "Salvos": aqui o conteudo e COPIADO. Cada anexo vira um material com um
arquivo novo do usuario (bytes copiados no storage com chave nova); post sem anexo vira uma
nota. Apagar o post ou o arquivo original depois nao afeta a copia.

A copia em si, tudo ou nada, esta em `materials/copy.py` (compartilhada).
"""

from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.storage import Storage
from estudos.modules.files.models import File
from estudos.modules.materials.copy import copy_files_to_materials
from estudos.modules.materials.models import Material
from estudos.modules.social.models import Post, PostAnswer, PostAttachment
from estudos.modules.social.service import question_view
from estudos.modules.social.visibility import get_visible_post
from estudos.modules.subjects.service import get_visible_subject
from estudos.modules.users.models import User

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
        "subject_id": subject_id,
        "title": title[:TITLE_MAX],
        "body": text,  # acompanha tambem cada anexo
        "origin": "post",
        "source_post_id": post.id,
        "source_label": handle or "@estudante",
        "ai_generated": post.ai_generated,  # a copia continua marcada como feita por IA
    }
    try:
        return await copy_files_to_materials(session, storage, viewer, originals, common, text)
    except IntegrityError:
        # Outra requisicao salvou o mesmo post nesta materia ao mesmo tempo.
        raise HTTPException(status.HTTP_409_CONFLICT, ALREADY_SAVED) from None
    except FileNotFoundError:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Um dos anexos do post nao esta mais disponivel"
        ) from None
