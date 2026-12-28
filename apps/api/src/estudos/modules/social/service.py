"""Publicar, apagar e ler posts (Fase 4). Comentarios e feed vem em outras tasks.

Toda leitura passa por `visibility` (`visible_posts` / `get_visible_post`) e todo `PostOut` sai
de `build_post_outs`: um montador so para detalhe, listas e a resposta da publicacao.
"""

from collections.abc import Sequence
from datetime import timedelta
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import and_, delete, func, select, tuple_
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.pagination import decode_cursor, encode_cursor
from estudos.core.text import normalize_search
from estudos.modules.ai.sharing import get_own_assistant_message
from estudos.modules.communities.models import Community
from estudos.modules.communities.visibility import (
    COMMUNITY_NOT_FOUND,
    active_role,
    get_visible_community,
    listed_communities,
)
from estudos.modules.files.models import File
from estudos.modules.files.service import in_use
from estudos.modules.profiles.policy import can_participate, can_publish, effective_audience
from estudos.modules.social.achievements import achievement_text, compute_achievement
from estudos.modules.social.models import (
    Comment,
    Post,
    PostAnswer,
    PostAttachment,
    PostSupport,
    SavedPost,
)
from estudos.modules.social.schemas import AnswerOut, FeedPage, PostIn, PostOut
from estudos.modules.social.visibility import (
    POST_NOT_FOUND,
    author_banned_from_community,
    get_own_post,
    get_visible_post,
    visible_posts,
)
from estudos.modules.subjects.models import Subject, Topic
from estudos.modules.subjects.service import get_visible_subject, get_visible_topic
from estudos.modules.users import clock
from estudos.modules.users.models import User
from estudos.modules.users.policy import is_restricted_minor

PAGE_SIZE = 20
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


async def _check_community(session: AsyncSession, user: User, community_id: UUID | None) -> None:
    """404 (o mesmo de comunidade inexistente) se ela nao e publica ou o autor nao e membro ativo.

    Quem PODE publicar ja foi conferido por `_publish_denial`; todo papel ativo publica.
    """
    if community_id is None:
        return
    community, membership = await get_visible_community(session, user, community_id)
    if community.visibility != "public" or active_role(membership) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, COMMUNITY_NOT_FOUND)


async def _check_ai_message(session: AsyncSession, user: User, ai_message_id: UUID | None) -> bool:
    """Resposta do Tutor que originou o post: so a do PROPRIO autor e do assistente.

    404 igual ao de um id que nao existe (nao revela mensagem alheia). E a unica origem do
    selo de IA do post; o texto continua livre (o autor pode mudar tudo).
    """
    if ai_message_id is None:
        return False
    await get_own_assistant_message(session, user, ai_message_id)
    return True


def _search_text(*parts: str | None) -> str:
    return normalize_search(" ".join(p for p in parts if p))[:SEARCH_TEXT_MAX]


async def create_post(session: AsyncSession, user: User, data: PostIn) -> Post:
    """Publica, ou devolve o post que o autor ja criou com o mesmo `client_id`.

    O repetido pode estar apagado ou em analise: quem monta a resposta (`build_post_out`) aplica a
    visibilidade de sempre (404 para o apagado).
    """
    # Permissao ANTES de qualquer consulta: quem nao pode publicar nao descobre nada.
    if (denial := _publish_denial(user)) is not None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, denial)

    # Serializa as publicacoes do mesmo usuario ate o commit: sem isto, publicacoes simultaneas
    # leem a mesma contagem e passam do teto, e a repeticao com o mesmo `client_id` nao veria o
    # post da primeira. Chave propria: nao disputa com os uploads. Vem antes da trava dos arquivos.
    await session.execute(
        select(func.pg_advisory_xact_lock(func.hashtextextended(f"post:{user.id}", 0)))
    )
    if data.client_id is not None:
        existing = await session.scalar(
            select(Post).where(Post.author_id == user.id, Post.client_id == data.client_id)
        )
        if existing is not None:
            return existing

    if user.profile_visibility == "followers" and data.visibility != "followers":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Seu perfil e so para seguidores: o post tambem precisa ser so para seguidores",
        )

    ai_generated = await _check_ai_message(session, user, data.ai_message_id)
    await _check_community(session, user, data.community_id)
    subject_id, topic_id = await _resolve_scope(session, user, data.subject_id, data.topic_id)
    files = await _lock_attachments(session, user, data.attachment_file_ids)
    if data.kind == "routine" and not any(f.mime.startswith("image/") for f in files):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "A rotina precisa de ao menos uma imagem"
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
        community_id=data.community_id,
        question=question,
        achievement=achievement,
        ai_generated=ai_generated,
        client_id=data.client_id,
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
    post = await get_own_post(session, user, post_id)
    if post.deleted_at is None:
        post.deleted_at = clock.utcnow()
        await session.commit()


# --- leitura ------------------------------------------------------------------------------


def post_counter(model, *conditions):
    """Subconsulta escalar: quantas linhas de `model` apontam para o `Post` da consulta externa."""
    return (
        select(func.count())
        .select_from(model)
        .where(model.post_id == Post.id, *conditions)
        .correlate(Post)
        .scalar_subquery()
    )


def _mine(model, viewer: User):
    return (
        select(model.post_id)
        .where(model.post_id == Post.id, model.user_id == viewer.id)
        .correlate(Post)
        .exists()
    )


def question_view(question: dict | None, *, reveal: bool, my_answer: int | None) -> dict | None:
    if question is None:
        return None
    return {
        "statement": question["statement"],
        "choices": question.get("choices"),
        "my_answer_index": my_answer,
        "correct_index": question.get("correct_index") if reveal else None,
        "explanation": question.get("explanation") if reveal else None,
    }


async def build_post_outs(
    session: AsyncSession, viewer: User, posts: Sequence[Post]
) -> list[PostOut]:
    """`PostOut` de cada post, na ordem recebida, em DUAS consultas para qualquer quantidade.

    1) autor, materia, assunto, comunidade, contadores e marcas do visitante;
    2) anexos de todos os posts por `IN`.
    Defesa em profundidade: a 1a consulta repete `visible_posts`; um post que o visitante nao
    pode ver e descartado (quem chama ja deveria ter filtrado).
    """
    ids = [p.id for p in posts]
    if not ids:
        return []
    my_answer = (
        select(PostAnswer.choice_index)
        .where(PostAnswer.post_id == Post.id, PostAnswer.user_id == viewer.id)
        .correlate(Post)
        .scalar_subquery()
    )
    rows = await session.execute(
        select(
            Post.id,
            User.id.label("author_id"),
            User.username,
            User.display_name,
            User.avatar_file_id,
            User.birth_date,
            User.profile_visibility,
            Subject.id.label("subject_id"),
            Subject.name.label("subject_name"),
            Topic.id.label("topic_id"),
            Topic.name.label("topic_name"),
            Community.id.label("community_id"),
            Community.name.label("community_name"),
            post_counter(PostSupport).label("support_count"),
            post_counter(Comment, Comment.deleted_at.is_(None), Comment.hidden_at.is_(None)).label(
                "comment_count"
            ),
            # A resposta do autor e gravada (ele ve a propria marca), mas nao conta como resposta.
            post_counter(PostAnswer, PostAnswer.user_id != Post.author_id).label("answer_count"),
            _mine(PostSupport, viewer).label("supported_by_me"),
            _mine(SavedPost, viewer).label("saved_by_me"),
            my_answer.label("my_answer"),
        )
        .join(User, User.id == Post.author_id)
        .outerjoin(Subject, Subject.id == Post.subject_id)
        .outerjoin(Topic, Topic.id == Post.topic_id)
        # Apagar a comunidade e logico e banir o autor nao mexe no post: a FK continua, o selo e
        # que some.
        .outerjoin(
            Community,
            and_(
                Community.id == Post.community_id,
                listed_communities(),
                ~author_banned_from_community(),
            ),
        )
        .where(Post.id.in_(ids), visible_posts(viewer))
    )
    extra = {row.id: row for row in rows}
    attachments: dict[UUID, list[dict]] = {}
    found = await session.execute(
        select(PostAttachment.post_id, PostAttachment.file_id, File.mime)
        .join(File, File.id == PostAttachment.file_id)
        .where(PostAttachment.post_id.in_(list(extra)))
        .order_by(PostAttachment.post_id, PostAttachment.position)
    )
    for post_id, file_id, mime in found:
        attachments.setdefault(post_id, []).append({"file_id": file_id, "mime": mime})

    out = []
    for post in posts:
        row = extra.get(post.id)
        if row is None:
            continue
        is_author = row.author_id == viewer.id
        audience = effective_audience(post.visibility, row.profile_visibility)
        show_avatar = is_author or can_participate(row.birth_date, row.username)
        out.append(
            PostOut(
                id=post.id,
                author={
                    "id": row.author_id,
                    "username": row.username,
                    "display_name": row.display_name,
                    "avatar_file_id": row.avatar_file_id if show_avatar else None,
                },
                kind=post.kind,
                title=post.title,
                body=post.body,
                visibility=post.visibility,
                audience="only_author" if audience == "none" else audience,
                subject=(
                    {"id": row.subject_id, "name": row.subject_name} if row.subject_id else None
                ),
                topic={"id": row.topic_id, "name": row.topic_name} if row.topic_id else None,
                community=(
                    {"id": row.community_id, "name": row.community_name}
                    if row.community_id
                    else None
                ),
                attachments=attachments.get(post.id, []),
                question=question_view(
                    post.question,
                    reveal=is_author or row.my_answer is not None,
                    my_answer=row.my_answer,
                ),
                achievement=post.achievement,
                support_count=row.support_count,
                comment_count=row.comment_count,
                answer_count=row.answer_count,
                supported_by_me=row.supported_by_me,
                saved_by_me=row.saved_by_me,
                status="em_analise" if post.hidden_at is not None else "visible",
                ai_generated=post.ai_generated,
                created_at=post.created_at,
            )
        )
    return out


async def build_post_out(session: AsyncSession, viewer: User, post: Post) -> PostOut:
    """Um post so. 404 se ele deixou de ser visivel entre a leitura e a montagem (corrida)."""
    outs = await build_post_outs(session, viewer, [post])
    if not outs:
        raise HTTPException(status.HTTP_404_NOT_FOUND, POST_NOT_FOUND)
    return outs[0]


async def read_post(session: AsyncSession, viewer: User, post_id: UUID) -> PostOut:
    post = await get_visible_post(session, viewer, post_id)
    return await build_post_out(session, viewer, post)


async def profile_posts(
    session: AsyncSession, viewer: User, author: User, cursor: str | None
) -> tuple[list[PostOut], str | None]:
    """Posts de `author` que `viewer` pode ver, mais novos primeiro, 20 por pagina.

    Quem chama ja conferiu que o perfil e visivel ao visitante.
    """
    query = select(Post).where(Post.author_id == author.id, visible_posts(viewer))
    if cursor is not None:
        before_at, before_id = decode_cursor(cursor)
        query = query.where(tuple_(Post.created_at, Post.id) < tuple_(before_at, before_id))
    query = query.order_by(Post.created_at.desc(), Post.id.desc()).limit(PAGE_SIZE + 1)
    posts = list(await session.scalars(query))
    page = posts[:PAGE_SIZE]
    next_cursor = None
    if len(posts) > PAGE_SIZE:
        next_cursor = encode_cursor(page[-1].created_at, page[-1].id)
    return await build_post_outs(session, viewer, page), next_cursor


# --- apoio, salvos e resposta de questao ----------------------------------------------------
# Toda rota com `{id}` de post entra por `get_visible_post`: post invisivel, apagado, bloqueado
# ou inexistente e 404, tambem para desfazer. Escritas idempotentes por ON CONFLICT DO NOTHING:
# repetir (ou duas requisicoes ao mesmo tempo) nao duplica nem falha.


async def _mark(session: AsyncSession, viewer: User, post_id: UUID, model) -> None:
    await get_visible_post(session, viewer, post_id)
    await session.execute(
        pg_insert(model)
        .values(user_id=viewer.id, post_id=post_id)
        .on_conflict_do_nothing(index_elements=["user_id", "post_id"])
    )
    await session.commit()


async def _unmark(session: AsyncSession, viewer: User, post_id: UUID, model) -> None:
    await get_visible_post(session, viewer, post_id)
    await session.execute(delete(model).where(model.user_id == viewer.id, model.post_id == post_id))
    await session.commit()


async def support_post(session: AsyncSession, viewer: User, post_id: UUID) -> None:
    await _mark(session, viewer, post_id, PostSupport)


async def unsupport_post(session: AsyncSession, viewer: User, post_id: UUID) -> None:
    await _unmark(session, viewer, post_id, PostSupport)


async def save_post(session: AsyncSession, viewer: User, post_id: UUID) -> None:
    """Marcador da lista "Salvos" (nao copia nada para a biblioteca)."""
    await _mark(session, viewer, post_id, SavedPost)


async def unsave_post(session: AsyncSession, viewer: User, post_id: UUID) -> None:
    await _unmark(session, viewer, post_id, SavedPost)


async def saved_posts(session: AsyncSession, viewer: User, cursor: str | None) -> FeedPage:
    """Salvos que o usuario ainda pode ver, do salvo mais recente ao mais antigo, 20 por pagina.

    A juncao com `visible_posts` e feita no SQL: post que ficou invisivel some da lista sem
    erro e sem ocupar vaga (o marcador continua no banco e volta se o post voltar a ser visivel).
    """
    query = (
        select(Post, SavedPost.created_at)
        .join(SavedPost, SavedPost.post_id == Post.id)
        .where(SavedPost.user_id == viewer.id, visible_posts(viewer))
    )
    if cursor is not None:
        before_at, before_id = decode_cursor(cursor)
        query = query.where(
            tuple_(SavedPost.created_at, SavedPost.post_id) < tuple_(before_at, before_id)
        )
    query = query.order_by(SavedPost.created_at.desc(), SavedPost.post_id.desc()).limit(
        PAGE_SIZE + 1
    )
    rows = (await session.execute(query)).all()
    page = rows[:PAGE_SIZE]
    next_cursor = None
    if len(rows) > PAGE_SIZE:
        last_post, last_saved_at = page[-1]
        next_cursor = encode_cursor(last_saved_at, last_post.id)
    items = await build_post_outs(session, viewer, [post for post, _ in page])
    return FeedPage(items=items, next_cursor=next_cursor)


async def answer_question(
    session: AsyncSession, viewer: User, post_id: UUID, choice_index: int
) -> AnswerOut:
    """Grava a PRIMEIRA resposta do usuario e devolve o resultado definitivo.

    Nao cria tentativa, erro, revisao nem atividade: a questao nao e do banco oficial. A
    resposta definitiva e sempre a lida do banco depois do ON CONFLICT: a segunda chamada (ou a
    perdedora de uma corrida) recebe a primeira, nunca o que mandou.
    """
    post = await get_visible_post(session, viewer, post_id)
    question = post.question if post.kind == "question" else None
    choices = question.get("choices") if question else None
    if not choices:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "Este post nao tem questao de multipla escolha"
        )
    if choice_index >= len(choices):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "Alternativa inexistente nesta questao"
        )
    await session.execute(
        pg_insert(PostAnswer)
        .values(user_id=viewer.id, post_id=post.id, choice_index=choice_index)
        .on_conflict_do_nothing(index_elements=["user_id", "post_id"])
    )
    await session.commit()
    chosen = await session.scalar(
        select(PostAnswer.choice_index).where(
            PostAnswer.user_id == viewer.id, PostAnswer.post_id == post.id
        )
    )
    correct = question["correct_index"]
    return AnswerOut(
        is_correct=chosen == correct, correct_index=correct, explanation=question.get("explanation")
    )
