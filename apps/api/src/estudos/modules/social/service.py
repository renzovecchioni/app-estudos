"""Publicar e apagar posts (Fase 4). Leitura, comentarios e feed vem em outras tasks."""

from datetime import timedelta
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.text import normalize_search
from estudos.modules.files.models import File
from estudos.modules.files.service import in_use
from estudos.modules.profiles.policy import can_publish
from estudos.modules.social.achievements import achievement_text, compute_achievement
from estudos.modules.social.models import Post, PostAttachment
from estudos.modules.social.schemas import PostIn
from estudos.modules.subjects.service import get_visible_subject, get_visible_topic
from estudos.modules.users import clock
from estudos.modules.users.models import User
from estudos.modules.users.policy import is_restricted_minor

DAILY_POST_LIMIT = 30
SEARCH_TEXT_MAX = 400  # tamanho da coluna `posts.search_text`


def _publish_denial(user: User) -> str | None:
    """Por que o PROPRIO usuario nao pode publicar (None se pode). Menor tem prioridade."""
    if can_publish(user.birth_date, user.username, user.profile_visibility):
        return None
    if is_restricted_minor(user.birth_date):
        return "Menores de 18 anos, ou sem data de nascimento, nao podem publicar na rede"
    if not user.username:
        return "Escolha um nome de usuario no perfil para publicar"
    return "Seu perfil e privado: mude a visibilidade do perfil para publicar"


async def _lock_attachments(session: AsyncSession, user: User, ids: list[UUID]) -> list[File]:
    """Arquivos do autor, ainda sem uso, na ordem pedida. 404 se nao e dele; 409 se ja em uso.

    FOR UPDATE (em ordem de id, sem deadlock): publicacoes simultaneas com o mesmo arquivo
    passam uma de cada vez pela checagem de uso.
    """
    if not ids:
        return []
    rows = await session.scalars(
        select(File).where(File.id.in_(ids)).order_by(File.id).with_for_update()
    )
    found = {f.id: f for f in rows}
    if len(found) != len(ids) or any(f.owner_id != user.id for f in found.values()):
        # 404 tambem para arquivo de outro usuario: nao revela que existe.
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Arquivo nao encontrado")
    used = await session.scalar(select(func.count()).where(File.id.in_(ids), in_use()))
    if used:
        raise HTTPException(status.HTTP_409_CONFLICT, "Um dos arquivos ja esta em uso")
    return [found[i] for i in ids]


async def _resolve_scope(
    session: AsyncSession, user: User, subject_id: UUID | None, topic_id: UUID | None
) -> tuple[UUID | None, UUID | None]:
    if subject_id is not None:
        await get_visible_subject(session, user, subject_id)
    if topic_id is not None:
        topic = await get_visible_topic(session, user, topic_id)
        if subject_id is not None and topic.subject_id != subject_id:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, "O assunto nao pertence a disciplina"
            )
        subject_id = topic.subject_id
    return subject_id, topic_id


def _search_text(*parts: str | None) -> str:
    return normalize_search(" ".join(p for p in parts if p))[:SEARCH_TEXT_MAX]


async def create_post(session: AsyncSession, user: User, data: PostIn) -> Post:
    # Permissao ANTES de qualquer consulta: quem nao pode publicar nao descobre nada.
    if (denial := _publish_denial(user)) is not None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, denial)
    if user.profile_visibility == "followers" and data.visibility != "followers":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Seu perfil e so para seguidores: o post tambem precisa ser so para seguidores",
        )

    subject_id, topic_id = await _resolve_scope(session, user, data.subject_id, data.topic_id)
    files = await _lock_attachments(session, user, data.attachment_file_ids)
    if data.kind == "routine" and not any(f.mime.startswith("image/") for f in files):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "A rotina precisa de ao menos uma imagem"
        )

    # Serializa as publicacoes do mesmo usuario ate o commit (sem isto, publicacoes simultaneas
    # leem a mesma contagem e passam do teto). Chave propria: nao disputa com os uploads.
    await session.execute(
        select(func.pg_advisory_xact_lock(func.hashtextextended(f"post:{user.id}", 0)))
    )
    recent = await session.scalar(
        select(func.count())
        .select_from(Post)
        .where(Post.author_id == user.id, Post.created_at >= func.now() - timedelta(hours=24))
    )  # inclui os apagados: apagar e publicar de novo nao burla o teto
    if recent >= DAILY_POST_LIMIT:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            f"Limite de {DAILY_POST_LIMIT} publicacoes em 24 horas. Tente mais tarde.",
        )

    body = data.body if data.body and data.body.strip() else None
    achievement = None
    if data.kind == "achievement":
        achievement = await compute_achievement(session, user, data.achievement_type)
        body = achievement_text(achievement)
    question = data.question.model_dump() if data.question else None

    post = Post(
        author_id=user.id,
        kind=data.kind,
        title=data.title if data.title and data.title.strip() else None,
        body=body,
        visibility=data.visibility,
        subject_id=subject_id,
        topic_id=topic_id,
        question=question,
        achievement=achievement,
        search_text=_search_text(data.title, body, question["statement"] if question else None),
    )
    session.add(post)
    try:
        await session.flush()
        session.add_all(
            PostAttachment(post_id=post.id, position=i, file_id=f.id) for i, f in enumerate(files)
        )
        await session.commit()
    except IntegrityError:
        # Rede de seguranca do indice unico (um arquivo so anexa a um post).
        await session.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "Um dos arquivos ja esta em uso") from None
    await session.refresh(post)
    return post


async def delete_post(session: AsyncSession, user: User, post_id: UUID) -> None:
    """Apaga logicamente. So o autor; repetir nao muda a data original."""
    post = await session.get(Post, post_id)
    if post is None or post.author_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Post nao encontrado")
    if post.deleted_at is None:
        post.deleted_at = clock.utcnow()
        await session.commit()
