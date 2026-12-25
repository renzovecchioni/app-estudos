"""Porta UNICA de leitura de posts: o predicado SQL de `policy.can_view_post`.

Toda rota que le ou age sobre um post de outra pessoa usa `visible_posts` (listas, contagens,
anexos) ou `get_visible_post` (um post por id). A paridade com a regra pura e testada no
produto cartesiano completo das dimensoes em `tests/test_visibility_parity.py`: mudou uma,
muda a outra no mesmo commit.
"""

from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import ColumnElement, and_, false, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from estudos.modules.communities.models import CommunityMember
from estudos.modules.profiles.models import Block, Follow
from estudos.modules.profiles.policy import can_participate
from estudos.modules.social.models import Post
from estudos.modules.users.models import User

# Mesma mensagem para inexistente, apagado, oculto, sem audiencia e bloqueio.
POST_NOT_FOUND = "Post nao encontrado"


def visible_posts(viewer: User) -> ColumnElement[bool]:
    """Condicao sobre `Post` equivalente a `can_view_post` para `viewer`.

    Apagado: ninguem. Autor: sempre. Os outros: sem bloqueio em nenhum sentido, nao oculto e
    a audiencia efetiva (post x perfil ATUAL do autor) permite: perfil privado -> ninguem;
    post e perfil publicos -> todos; senao, so seguidor `accepted` que ainda participa da rede
    (adulto com username: `can_participate` do visitante, avaliada aqui mesmo).
    Autocontida (subconsultas correlacionadas a `Post`): nao exige join com o autor.
    """
    author = aliased(User, name="post_author")
    blocked = (
        select(Block.blocker_id)
        .where(
            or_(
                and_(Block.blocker_id == viewer.id, Block.blocked_id == Post.author_id),
                and_(Block.blocker_id == Post.author_id, Block.blocked_id == viewer.id),
            )
        )
        .correlate(Post)
        .exists()
    )
    # Quem nao participa (menor restrito, sem username) nunca entra pelo ramo de seguidores.
    viewer_participates = can_participate(viewer.birth_date, viewer.username)
    follows_accepted = (
        select(Follow.follower_id)
        .where(
            Follow.follower_id == viewer.id,
            Follow.followee_id == Post.author_id,
            Follow.status == "accepted",
        )
        .correlate(Post)
        .exists()
    )
    audience_allows = (
        select(author.id)
        .where(
            author.id == Post.author_id,
            author.profile_visibility != "private",
            or_(
                and_(Post.visibility == "public", author.profile_visibility == "public"),
                follows_accepted if viewer_participates else false(),
            ),
        )
        .correlate(Post)
        .exists()
    )
    return and_(
        Post.deleted_at.is_(None),
        or_(
            Post.author_id == viewer.id,
            and_(Post.hidden_at.is_(None), ~blocked, audience_allows),
        ),
    )


def author_banned_from_community() -> ColumnElement[bool]:
    """O autor do `Post` da consulta externa esta banido da comunidade do rotulo dele.

    Tira o post do conteudo da comunidade (selo, ramo do feed e bonus). NAO muda quem o le: isso e
    so de `visible_posts`.
    """
    return (
        select(CommunityMember.user_id)
        .where(
            CommunityMember.community_id == Post.community_id,
            CommunityMember.user_id == Post.author_id,
            CommunityMember.status == "banned",
        )
        .correlate(Post)
        .exists()
    )


async def get_visible_post(session: AsyncSession, viewer: User, post_id: UUID) -> Post:
    """O post, se `viewer` pode ve-lo; senao 404 (sem dizer por que)."""
    post = await session.scalar(select(Post).where(Post.id == post_id, visible_posts(viewer)))
    if post is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, POST_NOT_FOUND)
    return post


async def get_own_post(session: AsyncSession, author: User, post_id: UUID) -> Post:
    """Post do PROPRIO autor, inclusive apagado (so para a acao de apagar, que e idempotente).

    Mais restrita que `get_visible_post`: nunca devolve post de outra pessoa (404).
    """
    post = await session.scalar(select(Post).where(Post.id == post_id, Post.author_id == author.id))
    if post is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, POST_NOT_FOUND)
    return post
