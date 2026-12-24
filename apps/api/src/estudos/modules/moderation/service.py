"""Denuncias e ocultacao (Fase 4; mensagens de canal na Fase 5).

Denunciar e um canal sem oraculo: o alvo precisa ser VISIVEL ao denunciante pelas mesmas portas
da leitura (`get_visible_post`, `get_visible_comment`, `get_readable_message`,
`can_see_profile`); senao o mesmo 404 de um alvo inexistente. So depois disso o "e o proprio?"
(422). Denuncias nunca sao lidas por rota nenhuma: so o operador as ve (`scripts/reports.py`).

Ocultacao automatica: 3 denunciantes DISTINTOS com denuncia aberta ocultam o post, o comentario
ou a mensagem, na mesma transacao do INSERT. A linha do alvo e travada (`FOR UPDATE`) antes de
inserir e contar: denuncias simultaneas se enfileiram e a ultima ve as outras (sem a trava, cada
uma so contaria a propria e o alvo nunca seria ocultado). Alvo ja revisado pelo operador (alguma
denuncia `dismissed`/`actioned`) nao e mais ocultado automaticamente (`_reviewed`). O operador
(`set_hidden`, `resolve`) toma a mesma trava da linha do alvo. Usuario denunciado so acumula a
fila. Mensagem que e ocultada ou restaurada avisa o canal na mesma transacao (`_set_hidden_at`).
"""

from datetime import datetime
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.modules.communities import events
from estudos.modules.communities.models import Message
from estudos.modules.communities.visibility import get_readable_message
from estudos.modules.moderation.models import Report
from estudos.modules.moderation.schemas import ReportIn
from estudos.modules.profiles.service import PROFILE_NOT_FOUND, can_see_profile
from estudos.modules.social.comments import get_visible_comment
from estudos.modules.social.models import Comment, Post
from estudos.modules.social.visibility import get_visible_post
from estudos.modules.users import clock
from estudos.modules.users.models import User

HIDE_THRESHOLD = 3
OWN_CONTENT = "Nao e possivel denunciar o proprio conteudo"
SELF_REPORT = "Nao e possivel denunciar a si mesmo"
_CONTENT = {"post": Post, "comment": Comment, "message": Message}


class ModerationError(ValueError):
    """Pedido invalido do operador (alvo inexistente/apagado, status ou denuncia invalida)."""


async def _visible_author(session: AsyncSession, viewer: User, data: ReportIn) -> UUID:
    """Autor do alvo (ou o proprio usuario denunciado), se o alvo e visivel; senao 404."""
    if data.target_type == "post":
        return (await get_visible_post(session, viewer, data.target_id)).author_id
    if data.target_type == "comment":
        return (await get_visible_comment(session, viewer, data.target_id)).author_id
    if data.target_type == "message":
        return (await get_readable_message(session, viewer, data.target_id)).author_id
    target = await session.get(User, data.target_id)
    if target is None or not await can_see_profile(session, viewer, target):
        raise HTTPException(status.HTTP_404_NOT_FOUND, PROFILE_NOT_FOUND)
    return target.id


async def _lock(session: AsyncSession, model, target_id: UUID):
    """Trava a linha do alvo ate o commit e a devolve atualizada."""
    return await session.scalar(
        select(model)
        .where(model.id == target_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


async def _set_hidden_at(
    session: AsyncSession, target: Post | Comment | Message, value: datetime | None
) -> None:
    """Oculta ou restaura o alvo ja travado. Quem esta com o canal aberto rele a lista."""
    target.hidden_at = value
    if isinstance(target, Message):
        await events.changed(session, target.channel_id)


async def _open_reporters(session: AsyncSession, target_type: str, target_id: UUID) -> int:
    return await session.scalar(
        select(func.count(func.distinct(Report.reporter_id))).where(
            Report.target_type == target_type,
            Report.target_id == target_id,
            Report.status == "open",
        )
    )


async def _reviewed(session: AsyncSession, target_type: str, target_id: UUID) -> bool:
    """O operador ja decidiu sobre este alvo: existe denuncia `dismissed` ou `actioned`.

    Alvo revisado nao e mais ocultado automaticamente (novas denuncias so entram na fila);
    senao 3 contas novas desfariam um `restore`. Seguro porque post, comentario e
    mensagem nao sao editaveis: o conteudo revisado e o mesmo de agora. Limite conhecido: `hide`
    seguido de `restore` sem nenhuma denuncia aberta naquele momento nao deixa rastro (nao ha
    linha para marcar), entao esse alvo continua sujeito a ocultacao automatica.
    """
    return bool(
        await session.scalar(
            select(
                select(Report.id)
                .where(
                    Report.target_type == target_type,
                    Report.target_id == target_id,
                    Report.status != "open",
                )
                .exists()
            )
        )
    )


async def create_report(session: AsyncSession, viewer: User, data: ReportIn) -> None:
    """Registra a denuncia (idempotente por denunciante e alvo) e oculta no limite."""
    author_id = await _visible_author(session, viewer, data)  # visibilidade ANTES de tudo
    if author_id == viewer.id:
        detail = SELF_REPORT if data.target_type == "user" else OWN_CONTENT
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail)
    model = _CONTENT.get(data.target_type)
    target = await _lock(session, model, data.target_id) if model is not None else None
    # Repetir o mesmo alvo nao cria outra linha. A restricao unica resolve tambem a corrida de
    # duas requisicoes iguais: a segunda espera a primeira e nao insere (sem IntegrityError).
    await session.execute(
        insert(Report)
        .values(
            reporter_id=viewer.id,
            target_type=data.target_type,
            target_id=data.target_id,
            reason=data.reason,
            details=data.details,
        )
        .on_conflict_do_nothing(constraint="uq_reports_reporter_target")
    )
    if (
        target is not None
        and target.deleted_at is None  # apagado enquanto esta denuncia esperava a trava
        and target.hidden_at is None
        and not await _reviewed(session, data.target_type, data.target_id)
        and await _open_reporters(session, data.target_type, data.target_id) >= HIDE_THRESHOLD
    ):
        await _set_hidden_at(session, target, clock.utcnow())
    await session.commit()


# --- operador (scripts/reports.py) ----------------------------------------------------------


async def set_hidden(
    session: AsyncSession, target_type: str, target_id: UUID, hidden: bool
) -> None:
    """Oculta (sem precisar de denuncias) ou restaura um post, comentario ou mensagem.

    Ocultar marca as denuncias abertas do alvo como `actioned`; restaurar limpa `hidden_at` e
    as marca como `dismissed`, para que nao voltem a somar na proxima denuncia. Nunca mexe em
    `deleted_at`: alvo apagado ou inexistente e `ModerationError`.
    """
    model = _CONTENT.get(target_type)
    if model is None:
        raise ModerationError("Tipo invalido: use post, comment ou message")
    target = await _lock(session, model, target_id)
    if target is None or target.deleted_at is not None:
        raise ModerationError(f"{target_type} {target_id} nao existe ou foi apagado")
    if hidden != (target.hidden_at is not None):
        await _set_hidden_at(session, target, clock.utcnow() if hidden else None)
    await session.execute(
        update(Report)
        .where(
            Report.target_type == target_type,
            Report.target_id == target_id,
            Report.status == "open",
        )
        .values(status="actioned" if hidden else "dismissed")
    )
    await session.commit()


async def resolve(session: AsyncSession, report_id: UUID, status: str) -> None:
    """Marca uma denuncia como `dismissed` ou `actioned`, sem tocar no conteudo."""
    if status not in ("dismissed", "actioned"):
        raise ModerationError("Status invalido: use dismissed ou actioned")
    report = await session.get(Report, report_id)
    if report is None:
        raise ModerationError(f"Denuncia {report_id} nao encontrada")
    model = _CONTENT.get(report.target_type)
    if model is not None:
        # Mesma trava da denuncia: a revisao e a contagem nunca se cruzam no meio.
        await _lock(session, model, report.target_id)
    report.status = status
    await session.commit()
