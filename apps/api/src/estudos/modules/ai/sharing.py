"""Resposta da IA fora do chat: salvar na biblioteca de uma materia e publicar na Rede.

A resposta so sai do chat por ato do proprio dono, e sempre com a marca de IA:
- biblioteca: `Material(kind="note", origin="ai", ai_generated=True)`; a marca nunca conta em
  estatistica, revisao nem sequencia (essas metricas medem o estudo do aluno, ADR 0006/0007);
- Rede: o post so ganha `ai_generated` por `PostIn.ai_message_id` (ver `social/service.py`).
"""

from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.modules.ai.models import AiMessage
from estudos.modules.materials.models import Material
from estudos.modules.subjects.service import get_visible_subject
from estudos.modules.users.models import User

AI_MESSAGE_NOT_FOUND = "Mensagem não encontrada"
ALREADY_SAVED = "Esta resposta já está nesta matéria"
AI_LABEL = "Gerado por IA"
TITLE_MAX = 200  # tamanho da coluna `materials.title`
_DEFAULT_TITLE_CHARS = 80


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

    Uma vez por (mensagem, materia): o esquema nao tem coluna que ligue o material a mensagem
    de IA, entao a repeticao e detectada por uma consulta TRAVADA (advisory lock por usuario e
    materia, mantida ate o commit) pelo texto da propria resposta numa nota de IA da mesma
    materia. Salvar duas respostas de texto identico na mesma materia conta como a mesma.
    """
    owner_id = user.id  # o commit expira `user`
    message = await get_own_assistant_message(session, user, message_id)
    await get_visible_subject(session, user, subject_id)
    await session.execute(
        select(
            func.pg_advisory_xact_lock(func.hashtextextended(f"ai_save:{owner_id}:{subject_id}", 0))
        )
    )
    already = await session.scalar(
        select(Material.id).where(
            Material.user_id == owner_id,
            Material.subject_id == subject_id,
            Material.origin == "ai",
            Material.kind == "note",
            Material.body == message.content,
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
        source_label=AI_LABEL,
        ai_generated=True,
    )
    session.add(material)
    await session.commit()
    await session.refresh(material)
    return material
