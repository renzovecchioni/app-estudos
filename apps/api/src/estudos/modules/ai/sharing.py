"""Resposta da IA fora do chat: salvar na biblioteca de uma materia e publicar na Rede.

A resposta so sai do chat por ato do proprio dono, e sempre com a marca de IA:
- biblioteca: `Material(kind="note", origin="ai", ai_generated=True)`; a marca nunca conta em
  estatistica, revisao nem sequencia (essas metricas medem o estudo do aluno, ADR 0006/0007);
- Rede: o post so ganha `ai_generated` por `PostIn.ai_message_id` (ver `social/service.py`).
"""

from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.modules.ai.models import AiMessage
from estudos.modules.materials.models import Material
from estudos.modules.subjects.service import get_visible_subject, subject_not_found
from estudos.modules.users.models import User

AI_MESSAGE_NOT_FOUND = "Mensagem não encontrada"
ALREADY_SAVED = "Esta resposta já está nesta matéria"
AI_LABEL = "Gerado por IA"
TITLE_MAX = 200  # tamanho da coluna `materials.title`
_DEFAULT_TITLE_CHARS = 80
FOREIGN_KEY_VIOLATION = "23503"  # SQLSTATE do Postgres


async def get_own_assistant_message(
    session: AsyncSession, user: User, message_id: UUID, *, lock: bool = False
) -> AiMessage:
    """Resposta do assistente numa conversa do proprio usuario. Qualquer outra coisa (mensagem do
    usuario, de outra pessoa, apagada ou inexistente) e o mesmo 404."""
    query = select(AiMessage).where(
        AiMessage.id == message_id, AiMessage.user_id == user.id, AiMessage.role == "assistant"
    )
    message = await session.scalar(query.with_for_update() if lock else query)
    if message is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, AI_MESSAGE_NOT_FOUND)
    return message


def default_title(content: str) -> str:
    """Primeira linha nao vazia da resposta, cortada; `Resposta da IA` se nao houver texto."""
    first = next((line.strip() for line in content.splitlines() if line.strip()), "")
    if len(first) > _DEFAULT_TITLE_CHARS:
        first = first[: _DEFAULT_TITLE_CHARS - 1].rstrip() + "…"
    return first or "Resposta da IA"


async def save_to_subject(
    session: AsyncSession, user: User, message_id: UUID, subject_id: UUID, title: str | None
) -> Material:
    """Grava a resposta como nota da materia. Mensagem primeiro, materia depois (404 igual).

    Uma vez por (mensagem, materia), garantido pelo indice unico parcial
    `uq_materials_ai_message_per_subject` (a pre-checagem so devolve o 409 limpo; a corrida cai no
    `IntegrityError`, que vira o mesmo 409). Mensagens diferentes de texto igual nao colidem e
    editar o corpo da nota salva nao abre brecha.
    """
    owner_id = user.id  # o commit e o rollback expiram `user`
    message = await get_own_assistant_message(session, user, message_id)
    await get_visible_subject(session, user, subject_id)
    # Pre-checagem so para o 409 limpo; a garantia e o indice unico (mensagem, materia).
    already = await session.scalar(
        select(Material.id).where(
            Material.source_ai_message_id == message.id, Material.subject_id == subject_id
        )
    )
    if already is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, ALREADY_SAVED)
    material = Material(
        user_id=owner_id,
        subject_id=subject_id,
        kind="note",
        title=(title or default_title(message.content))[:TITLE_MAX],
        body=message.content,
        origin="ai",
        source_ai_message_id=message.id,
        source_label=AI_LABEL,
        ai_generated=True,
    )
    session.add(material)
    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        # A mensagem ou a materia foi apagada depois da conferencia: o 404 de sempre.
        constraint = getattr(exc.orig.__cause__, "constraint_name", None)
        if constraint == "fk_materials_source_ai_message":
            raise HTTPException(status.HTTP_404_NOT_FOUND, AI_MESSAGE_NOT_FOUND) from None
        if constraint != "uq_materials_ai_message_per_subject":
            if exc.orig.sqlstate == FOREIGN_KEY_VIOLATION:
                raise subject_not_found() from None
            raise
        # Outra requisicao salvou a mesma resposta nesta materia ao mesmo tempo.
        raise HTTPException(status.HTTP_409_CONFLICT, ALREADY_SAVED) from None
    await session.refresh(material)
    return material
