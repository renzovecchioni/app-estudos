"""Comentarios de post: comentar, listar, apagar e marcar (Fase 4).

Porta UNICA de leitura de comentario por id: `get_visible_comment`. Toda rota com
`{comment_id}` (apagar, marcar, e as denuncias da Task 12) entra por ela; o post vem sempre
de `visibility.visible_posts`, nunca por outro caminho.

Ordem da lista: comentarios de topo do mais ANTIGO ao mais novo (leitura de conversa, como numa
discussao); as respostas tambem. Um comentario apagado com respostas visiveis fica na lista como
"removido" (sem texto e sem autor, para nao identificar quem escreveu nem quem apagou); sem
respostas visiveis, some. O mesmo vale para um topo que o visitante nao pode ler (oculto pela
moderacao, de autor bloqueado em qualquer sentido, ou de autor que virou menor restrito): vira
EXATAMENTE o mesmo "removido" (nenhum campo a mais: nao denuncia o motivo) e as respostas
legiveis continuam sob ele; as respostas em si sao filtradas por visitante.
"""

from collections.abc import Sequence
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import ColumnElement, and_, func, or_, select, tuple_, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from estudos.core.pagination import decode_cursor, encode_cursor
from estudos.modules.profiles.models import Block
from estudos.modules.profiles.policy import can_participate
from estudos.modules.profiles.service import adult_filter, require_participation
from estudos.modules.social.models import Comment, Post
from estudos.modules.social.schemas import CommentIn, CommentOut, CommentPage, CommentThread
from estudos.modules.social.visibility import get_visible_post, visible_posts
from estudos.modules.users import clock
from estudos.modules.users.models import User

PAGE_SIZE = 20
MAX_REPLIES = 50
# Mesma mensagem para inexistente, apagado, oculto, post invisivel, bloqueio e sem permissao.
COMMENT_NOT_FOUND = "Comentario nao encontrado"
INVALID_PARENT = "Comentario pai invalido"


def _readable(viewer: User, model) -> ColumnElement[bool]:
    """Condicao sobre `model` (`Comment` ou um alias): o visitante pode ler este comentario.

    Nao apagado; e o autor, ou (nao oculto, sem bloqueio com o autor em nenhum sentido e o autor
    e maior de idade com data de nascimento conhecida HOJE: quem comentou como adulto e depois
    virou menor restrito some para os outros). Adulto sem username continua legivel.
    """
    blocked = (
        select(Block.blocker_id)
        .where(
            or_(
                and_(Block.blocker_id == viewer.id, Block.blocked_id == model.author_id),
                and_(Block.blocker_id == model.author_id, Block.blocked_id == viewer.id),
            )
        )
        .correlate(model)
        .exists()
    )
    author_is_adult = (
        select(User.id)
        .where(User.id == model.author_id, adult_filter())
        .correlate(model)
        .offset(0)  # busca pela chave; sem ele o Postgres monta um hash de todos os adultos
        .exists()
    )
    return and_(
        model.deleted_at.is_(None),
        or_(
            model.author_id == viewer.id,
            and_(model.hidden_at.is_(None), ~blocked, author_is_adult),
        ),
    )


async def _get_visible(
    session: AsyncSession, viewer: User, comment_id: UUID
) -> tuple[Comment, UUID]:
    """O comentario e o autor do post, se o visitante pode le-lo; senao 404."""
    found = (
        await session.execute(
            select(Comment, Post.author_id)
            .join(Post, Post.id == Comment.post_id)
            .where(Comment.id == comment_id, visible_posts(viewer), _readable(viewer, Comment))
        )
    ).first()
    if found is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, COMMENT_NOT_FOUND)
    return found[0], found[1]


async def get_visible_comment(session: AsyncSession, viewer: User, comment_id: UUID) -> Comment:
    """O comentario, se `viewer` pode le-lo; senao 404 com a mesma mensagem, nunca 403.

    Regras (todas viram o MESMO 404, sem dizer qual):
    - o comentario nao existe ou esta APAGADO (para todos, inclusive o autor; na lista ele so
      aparece como "removido", nunca por id);
    - o POST dele nao e visivel ao visitante (`visible_posts`: audiencia, perfil privado,
      bloqueio com o autor do post, apagado, oculto);
    - o autor do comentario tem bloqueio com o visitante, em qualquer sentido;
    - o autor do comentario e hoje menor restrito (menor de 18 ou sem data de nascimento);
    - o comentario esta OCULTO pela moderacao e o visitante nao e o autor dele (comentario
      oculto e post oculto sao independentes: o autor do post tambem recebe 404).
    O proprio autor do comentario passa pelas tres ultimas regras. Quem apaga ou marca ainda
    precisa de papel (autor do comentario ou do post) conferido por quem chama.
    """
    return (await _get_visible(session, viewer, comment_id))[0]


# --- montagem -------------------------------------------------------------------------------


async def build_comment_outs(
    session: AsyncSession,
    viewer: User,
    comments: Sequence[Comment],
    unreadable: frozenset[UUID] = frozenset(),
) -> list[CommentOut]:
    """`CommentOut` de cada comentario, na ordem recebida, com UMA consulta de autores.

    Apagado ou ilegivel para o visitante (`unreadable`: oculto, autor bloqueado ou menor
    restrito) vira o mesmo marcador "removido": sem autor, sem texto e sem marca.
    """
    author_ids = {c.author_id for c in comments if c.deleted_at is None and c.id not in unreadable}
    authors: dict[UUID, User] = {}
    if author_ids:
        rows = await session.scalars(select(User).where(User.id.in_(author_ids)))
        authors = {u.id: u for u in rows}
    out = []
    for c in comments:
        removed = c.deleted_at is not None or c.id in unreadable
        author = None
        if not removed:
            u = authors[c.author_id]
            # A foto so sai quando e legivel para o visitante: e ele mesmo, ou o autor participa
            # da rede com perfil nao privado (bloqueio ja foi filtrado em `_readable`).
            show_avatar = u.id == viewer.id or (
                can_participate(u.birth_date, u.username) and u.profile_visibility != "private"
            )
            author = {
                "id": u.id,
                "username": u.username,
                "display_name": u.display_name,
                "avatar_file_id": u.avatar_file_id if show_avatar else None,
            }
        out.append(
            CommentOut(
                id=c.id,
                post_id=c.post_id,
                parent_id=c.parent_id,
                author=author,
                body=None if removed else c.body,
                mark=None if removed else c.mark,
                status="removido" if removed else ("em_analise" if c.hidden_at else "visible"),
                created_at=c.created_at,
            )
        )
    return out


# --- comentar e listar ----------------------------------------------------------------------


async def create_comment(
    session: AsyncSession, viewer: User, post_id: UUID, data: CommentIn
) -> CommentOut:
    # Permissao ANTES de qualquer consulta: quem nao participa nao descobre nada.
    require_participation(viewer, "comentar")
    # Post visivel (inclui bloqueio com o autor do post); depois o comentario pai.
    post = await get_visible_post(session, viewer, post_id)
    parent_id = None
    if data.parent_id is not None:
        parent = await session.scalar(
            select(Comment).where(
                Comment.id == data.parent_id,
                Comment.post_id == post.id,
                _readable(viewer, Comment),
            )
        )
        if parent is None:  # de outro post, inexistente, apagado ou invisivel: mesma recusa
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, INVALID_PARENT)
        parent_id = parent.parent_id or parent.id  # um nivel so: resposta a resposta anexa ao topo
        if parent.parent_id is not None:
            # O topo precisa ser legivel ao comentarista (ou apagado: segue sob "removido");
            # senao o comentario cairia numa conversa que ele nao ve.
            top_ok = await session.scalar(
                select(Comment.id).where(
                    Comment.id == parent.parent_id,
                    or_(_readable(viewer, Comment), Comment.deleted_at.is_not(None)),
                )
            )
            if top_ok is None:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, INVALID_PARENT)
    comment = Comment(post_id=post.id, author_id=viewer.id, parent_id=parent_id, body=data.body)
    session.add(comment)
    await session.commit()
    await session.refresh(comment)
    return (await build_comment_outs(session, viewer, [comment]))[0]


async def list_comments(
    session: AsyncSession, viewer: User, post_id: UUID, cursor: str | None
) -> CommentPage:
    """Comentarios de topo (20 por pagina) com as respostas (ate 50 cada), em 5 consultas."""
    post = await get_visible_post(session, viewer, post_id)
    reply = aliased(Comment)
    has_visible_reply = (
        select(reply.id)
        .where(reply.parent_id == Comment.id, _readable(viewer, reply))
        .correlate(Comment)
        .exists()
    )
    readable = _readable(viewer, Comment)
    query = select(Comment, readable.label("readable")).where(
        Comment.post_id == post.id,
        Comment.parent_id.is_(None),
        # Um topo ilegivel (apagado, oculto, de bloqueado) so entra como "removido", se ainda
        # tiver resposta que o visitante le: filtrado no SQL, nao ocupa vaga da pagina.
        or_(readable, has_visible_reply),
    )
    if cursor is not None:
        after_at, after_id = decode_cursor(cursor)
        query = query.where(tuple_(Comment.created_at, Comment.id) > tuple_(after_at, after_id))
    query = query.order_by(Comment.created_at, Comment.id).limit(PAGE_SIZE + 1)
    rows = (await session.execute(query)).all()
    tops = [c for c, _ in rows]
    unreadable = frozenset(c.id for c, ok in rows if not ok)
    page = tops[:PAGE_SIZE]
    next_cursor = None
    if len(tops) > PAGE_SIZE:
        next_cursor = encode_cursor(page[-1].created_at, page[-1].id)

    replies_by_top: dict[UUID, list[Comment]] = {c.id: [] for c in page}
    if page:
        numbered = (
            select(
                Comment,
                func.row_number()
                .over(partition_by=Comment.parent_id, order_by=(Comment.created_at, Comment.id))
                .label("position"),
            )
            .where(Comment.parent_id.in_(replies_by_top), _readable(viewer, Comment))
            .subquery()
        )
        row = aliased(Comment, numbered)
        found = await session.scalars(
            select(row)
            .where(numbered.c.position <= MAX_REPLIES)
            .order_by(row.parent_id, row.created_at, row.id)
        )
        for r in found:
            replies_by_top[r.parent_id].append(r)

    flat = page + [r for top in page for r in replies_by_top[top.id]]
    outs = {o.id: o for o in await build_comment_outs(session, viewer, flat, unreadable)}
    items = [
        CommentThread(
            **outs[top.id].model_dump(),
            replies=[outs[r.id] for r in replies_by_top[top.id]],
        )
        for top in page
    ]
    return CommentPage(items=items, next_cursor=next_cursor)


# --- apagar e marcar ------------------------------------------------------------------------


async def _lock_post(session: AsyncSession, post_id: UUID) -> str:
    """Trava a linha do post ate o commit (serializa apagar/marcar no mesmo post); devolve `kind`.

    Sem isto, duas marcas `accepted` simultaneas limpam a anterior, nao veem uma a outra e a
    segunda esbarra no indice unico parcial (500).
    """
    return await session.scalar(select(Post.kind).where(Post.id == post_id).with_for_update())


async def delete_comment(session: AsyncSession, viewer: User, comment_id: UUID) -> None:
    """Apaga logicamente: o autor do comentario ou o autor do post. Repetir e 404.

    Apagar um comentario de topo nao apaga as respostas (ficam sob "removido"). O comentario
    apagado perde a marca (a solucao aceita nao fica presa a um texto que ja nao existe).
    """
    comment, post_author_id = await _get_visible(session, viewer, comment_id)
    if viewer.id not in (comment.author_id, post_author_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, COMMENT_NOT_FOUND)
    await _lock_post(session, comment.post_id)
    await session.refresh(comment)  # depois do travamento: o que outra requisicao acabou de fazer
    if comment.deleted_at is not None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, COMMENT_NOT_FOUND)
    comment.deleted_at = clock.utcnow()
    comment.mark = None
    await session.commit()


async def mark_comment(
    session: AsyncSession, viewer: User, comment_id: UUID, mark: str | None
) -> CommentOut:
    """So o autor do post, so em duvida (`doubt`). `accepted` troca a anterior (uma por post)."""
    comment, post_author_id = await _get_visible(session, viewer, comment_id)
    if viewer.id != post_author_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, COMMENT_NOT_FOUND)
    kind = await _lock_post(session, comment.post_id)
    if kind != "doubt":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "So e possivel marcar comentarios de uma duvida"
        )
    await session.refresh(comment)
    if comment.deleted_at is not None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, COMMENT_NOT_FOUND)
    if mark == "accepted":
        await session.execute(
            update(Comment)
            .where(
                Comment.post_id == comment.post_id,
                Comment.mark == "accepted",
                Comment.id != comment.id,
            )
            .values(mark=None)
        )
    comment.mark = mark
    await session.commit()
    await session.refresh(comment)
    return (await build_comment_outs(session, viewer, [comment]))[0]
