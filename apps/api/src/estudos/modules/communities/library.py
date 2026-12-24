"""Salvar uma mensagem de canal na biblioteca de uma materia (copia, privada a quem salva).

A permissao vale so no momento de salvar: perder o acesso ao canal depois, ou a mensagem ser
apagada, nao apaga a copia. Basta LER a mensagem (nao e preciso ser membro nem participar da rede:
menor restrito salva da comunidade privada dele).

Corrida: nenhuma trava de comunidade (ver a ordem no topo de `members`). Dois pedidos iguais podem
copiar os bytes ao mesmo tempo; o indice unico de `materials` deixa um so confirmar, e o outro
desfaz tudo, inclusive os bytes que gravou (`materials/copy.py`).
"""

from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.storage import Storage
from estudos.modules.communities.messages import load_questions
from estudos.modules.communities.models import Channel, Message, MessageAttachment
from estudos.modules.communities.visibility import MESSAGE_NOT_FOUND, get_readable_message
from estudos.modules.files.models import File
from estudos.modules.materials.copy import copy_files_to_materials
from estudos.modules.materials.models import Material
from estudos.modules.subjects.service import get_visible_subject
from estudos.modules.users.models import User

ALREADY_SAVED = "Esta mensagem ja esta nesta materia"
SOURCE_LABEL_MAX = 100  # tamanho da coluna `materials.source_label`


def build_source_label(username: str | None, channel_name: str) -> str:
    return f"@{username or 'estudante'} · #{channel_name}"[:SOURCE_LABEL_MAX]


async def _message_text(session: AsyncSession, message: Message) -> str | None:
    """O corpo e, se ha questao, so o enunciado: `load_questions` nem le o gabarito do banco."""
    parts = [message.body] if message.body else []
    if message.question_id is not None:
        question = (await load_questions(session, {message.question_id})).get(message.question_id)
        if question is not None:
            parts.append(f"Questao: {question.statement}")
    return "\n\n".join(parts) or None


async def save_message_to_subject(
    session: AsyncSession, storage: Storage, viewer: User, message_id: UUID, subject_id: UUID
) -> list[Material]:
    """Um material por anexo (com o texto da mensagem) ou, sem anexo, uma nota."""
    # Ordem fixa: a mensagem primeiro (404 sem revelar nada da materia), depois a materia.
    message = await get_readable_message(session, viewer, message_id)
    await get_visible_subject(session, viewer, subject_id)
    already = await session.scalar(
        select(Material.id)
        .where(
            Material.user_id == viewer.id,
            Material.source_message_id == message.id,
            Material.subject_id == subject_id,
        )
        .limit(1)
    )
    if already is not None:  # antes de copiar qualquer byte
        raise HTTPException(status.HTTP_409_CONFLICT, ALREADY_SAVED)

    username, channel_name = (
        await session.execute(
            select(User.username, Channel.name)
            .select_from(Message)
            .join(User, User.id == Message.author_id)
            .join(Channel, Channel.id == Message.channel_id)
            .where(Message.id == message.id)
        )
    ).one()
    originals = list(
        await session.scalars(
            select(File)
            .join(MessageAttachment, MessageAttachment.file_id == File.id)
            .where(MessageAttachment.message_id == message.id)
            .order_by(MessageAttachment.position)
        )
    )
    text = await _message_text(session, message)
    if text is None and not originals:  # so tinha uma questao, que saiu do catalogo
        raise HTTPException(status.HTTP_404_NOT_FOUND, MESSAGE_NOT_FOUND)
    common = {
        "subject_id": subject_id,
        "title": f"Material de @{username}" if username else "Material de um estudante",
        "body": text,
        "origin": "message",
        "source_message_id": message.id,
        "source_label": build_source_label(username, channel_name),
    }
    try:
        return await copy_files_to_materials(session, storage, viewer, originals, common, text)
    except IntegrityError:
        # Outra requisicao salvou a mesma mensagem nesta materia ao mesmo tempo.
        raise HTTPException(status.HTTP_409_CONFLICT, ALREADY_SAVED) from None
    except FileNotFoundError:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Um dos anexos da mensagem nao esta mais disponivel"
        ) from None
