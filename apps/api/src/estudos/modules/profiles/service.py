from datetime import date
from typing import Literal
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import and_, delete, func, or_, select, tuple_, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.pagination import decode_cursor, encode_cursor
from estudos.modules.profiles import policy
from estudos.modules.profiles.models import Block, Follow
from estudos.modules.social.models import Post
from estudos.modules.social.visibility import visible_posts
from estudos.modules.users.models import User
from estudos.modules.users.policy import ADULT_AGE, is_restricted_minor

PAGE_SIZE = 20
MAX_REQUESTS = 100
# Mesma mensagem para inexistente, privado, menor e bloqueio: a resposta nao revela nada.
PROFILE_NOT_FOUND = "Perfil nao encontrado"


async def blocked_ids(session: AsyncSession, user_id: UUID) -> set[UUID]:
    """Quem eu bloqueei e quem me bloqueou (o bloqueio vale nos dois sentidos)."""
    rows = await session.execute(
        select(Block.blocker_id, Block.blocked_id).where(
            or_(Block.blocker_id == user_id, Block.blocked_id == user_id)
        )
    )
    return {other for pair in rows for other in pair if other != user_id}


async def _lock_pair(session: AsyncSession, a: UUID, b: UUID) -> None:
    """Trava (ate o fim da transacao) o par de usuarios, em qualquer ordem.

    Seguir e bloquear tomam a mesma trava: quem chega depois ve o resultado do outro. Sem ela,
    um seguimento conferido antes do bloqueio poderia ser gravado depois dele.
    """
    key = ":".join(sorted((str(a), str(b))))
    await session.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(key, 0))))


async def is_blocked_between(session: AsyncSession, a: UUID, b: UUID) -> bool:
    found = await session.scalar(
        select(Block.blocker_id)
        .where(
            or_(
                and_(Block.blocker_id == a, Block.blocked_id == b),
                and_(Block.blocker_id == b, Block.blocked_id == a),
            )
        )
        .limit(1)
    )
    return found is not None


async def block(session: AsyncSession, blocker_id: UUID, blocked_id: UUID) -> None:
    """Cria o bloqueio (idempotente) e desfaz os seguimentos entre os dois, na mesma transacao."""
    await _lock_pair(session, blocker_id, blocked_id)
    await session.execute(
        insert(Block).values(blocker_id=blocker_id, blocked_id=blocked_id).on_conflict_do_nothing()
    )
    await session.execute(
        delete(Follow).where(
            or_(
                and_(Follow.follower_id == blocker_id, Follow.followee_id == blocked_id),
                and_(Follow.follower_id == blocked_id, Follow.followee_id == blocker_id),
            )
        )
    )
    await session.flush()


async def drop_all_follows(session: AsyncSession, user_id: UUID) -> None:
    """Desfaz todos os seguimentos do usuario, como seguidor e como seguido (aceitos e pedidos).

    Usado quando ele vira menor restrito: menor nao segue nem e seguido (ADR 0005).
    """
    await session.execute(
        delete(Follow).where(or_(Follow.follower_id == user_id, Follow.followee_id == user_id))
    )


async def unblock(session: AsyncSession, blocker_id: UUID, blocked_id: UUID) -> None:
    await session.execute(
        delete(Block).where(Block.blocker_id == blocker_id, Block.blocked_id == blocked_id)
    )
    await session.flush()


def _adult_cutoff(today: date | None = None) -> date:
    """Quem nasceu nesta data ou antes ja tem 18 anos (mesma conta de `is_restricted_minor`)."""
    today = today or date.today()
    try:
        return today.replace(year=today.year - ADULT_AGE)
    except ValueError:  # 29 de fevereiro em ano sem 29/02 18 anos atras
        return today.replace(year=today.year - ADULT_AGE, day=28)


def adult_filter(today: date | None = None):
    """SQL de `not is_restricted_minor`: maior de idade com data de nascimento conhecida."""
    return and_(User.birth_date.is_not(None), User.birth_date <= _adult_cutoff(today))


def participant_filter(today: date | None = None):
    """SQL de `can_participate`: username preenchido e maior de idade com data conhecida."""
    return and_(User.username.is_not(None), adult_filter(today))


async def _target_by_username(session: AsyncSession, username: str) -> User | None:
    return await session.scalar(select(User).where(User.username == username.strip().lower()))


def require_participation(user: User, action: str) -> None:
    """403 se o PROPRIO usuario nao participa da rede (menor restrito ou sem username).

    Fonte unica da mensagem de seguir e de comentar; `action` e o verbo ("seguir", "comentar").
    """
    if not policy.can_participate(user.birth_date, user.username):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            f"Informe seu nome de usuario e sua data de nascimento (18 anos ou mais) para {action}",
        )


async def follow(
    session: AsyncSession, follower: User, username: str
) -> Literal["accepted", "pending"]:
    """Segue (idempotente: repetir devolve o estado atual). Recusas viram 404, sem revelar nada."""
    require_participation(follower, "seguir")
    not_found = HTTPException(status.HTTP_404_NOT_FOUND, PROFILE_NOT_FOUND)
    target = await _target_by_username(session, username)
    if target is None:
        raise not_found
    if target.id == follower.id:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "Voce nao pode seguir a si mesmo"
        )
    # O bloqueio e checado aqui, na hora de gravar, com o par travado contra `block()`.
    await _lock_pair(session, follower.id, target.id)
    initial = policy.can_follow(
        target_visibility=target.profile_visibility,
        target_has_username=bool(target.username),
        target_is_minor=is_restricted_minor(target.birth_date),
        follower_can_participate=True,
        blocked=await is_blocked_between(session, follower.id, target.id),
        is_self=False,
    )
    if initial is None:
        raise not_found
    # Dois pedidos simultaneos criam uma linha so; o segundo nao faz nada e le o estado atual.
    await session.execute(
        insert(Follow)
        .values(follower_id=follower.id, followee_id=target.id, status=initial)
        .on_conflict_do_nothing()
    )
    current = await session.scalar(
        select(Follow.status).where(
            Follow.follower_id == follower.id, Follow.followee_id == target.id
        )
    )
    if current is None:  # o alvo bloqueou no meio do caminho e o bloqueio apagou a linha
        raise not_found
    return current


async def unfollow(session: AsyncSession, follower_id: UUID, username: str) -> None:
    """Deixa de seguir e cancela pedido pendente. Sempre igual para quem existe ou nao."""
    target = await _target_by_username(session, username)
    if target is not None:
        await session.execute(
            delete(Follow).where(Follow.follower_id == follower_id, Follow.followee_id == target.id)
        )


async def pending_requests(session: AsyncSession, owner_id: UUID) -> list[User]:
    hidden = await blocked_ids(session, owner_id)
    query = (
        select(User)
        .join(Follow, Follow.follower_id == User.id)
        .where(Follow.followee_id == owner_id, Follow.status == "pending", participant_filter())
        .order_by(Follow.created_at.desc(), User.id.desc())
        .limit(MAX_REQUESTS)
    )
    if hidden:
        query = query.where(User.id.not_in(hidden))
    return list(await session.scalars(query))


async def answer_request(
    session: AsyncSession, owner_id: UUID, follower_id: UUID, *, accept: bool
) -> None:
    """Aceita ou recusa um pedido pendente recebido. Qualquer outra situacao e 404."""
    not_found = HTTPException(status.HTTP_404_NOT_FOUND, "Pedido nao encontrado")
    row = await session.execute(
        select(User.birth_date, User.username)
        .join(Follow, Follow.follower_id == User.id)
        .where(
            Follow.follower_id == follower_id,
            Follow.followee_id == owner_id,
            Follow.status == "pending",
        )
    )
    found = row.first()
    if found is None or await is_blocked_between(session, owner_id, follower_id):
        raise not_found
    if accept:
        if not policy.can_participate(found.birth_date, found.username):
            raise not_found
        result = await session.execute(
            update(Follow)
            .where(
                Follow.follower_id == follower_id,
                Follow.followee_id == owner_id,
                Follow.status == "pending",
            )
            .values(status="accepted")
        )
    else:
        result = await session.execute(
            delete(Follow).where(
                Follow.follower_id == follower_id,
                Follow.followee_id == owner_id,
                Follow.status == "pending",
            )
        )
    if result.rowcount == 0:  # outra requisicao respondeu primeiro
        raise not_found


async def can_see_profile(session: AsyncSession, viewer: User, target: User) -> bool:
    """Cabecalho do perfil (e a foto): o dono sempre; os outros so se o alvo participa da Rede
    (adulto com username), nao ha bloqueio em nenhum sentido e o perfil nao e privado."""
    if target.id == viewer.id:
        return True
    if not policy.can_participate(target.birth_date, target.username):
        return False
    return policy.can_view_profile(
        is_self=False,
        profile_visibility=target.profile_visibility,
        blocked=await is_blocked_between(session, viewer.id, target.id),
    )


async def visible_profile(session: AsyncSession, viewer: User, username: str) -> User:
    """O perfil pedido, ou 404 com a mesma mensagem para inexistente, privado, menor e bloqueio."""
    target = await _target_by_username(session, username)
    if target is None or not await can_see_profile(session, viewer, target):
        raise HTTPException(status.HTTP_404_NOT_FOUND, PROFILE_NOT_FOUND)
    return target


async def _lists_visible(session: AsyncSession, viewer: User, target: User) -> bool:
    """Se o visitante ve as listas de seguidores/seguindo de um perfil cujo cabecalho ele ve:
    o dono, perfil publico, ou seguidor aceito de perfil `followers`."""
    if target.id == viewer.id or target.profile_visibility == "public":
        return True
    accepted = await session.scalar(
        select(Follow.follower_id).where(
            Follow.follower_id == viewer.id,
            Follow.followee_id == target.id,
            Follow.status == "accepted",
        )
    )
    return accepted is not None


async def _connections_query(
    session: AsyncSession,
    viewer: User,
    target: User,
    direction: Literal["followers", "following"],
    *,
    apply_viewer_blocks: bool = True,
):
    """Vinculos aceitos de `target` que o visitante pode ver. Base das listas e dos contadores.

    Sem `apply_viewer_blocks` a contagem nao depende de quem ve: quem nao ve as listas nao pode
    descobrir vinculos bloqueando alguem e comparando o contador.
    """
    if direction == "followers":
        owner_col, other_col = Follow.followee_id, Follow.follower_id
    else:
        owner_col, other_col = Follow.follower_id, Follow.followee_id
    query = (
        select(User, Follow.created_at)
        .join(Follow, other_col == User.id)
        .where(owner_col == target.id, Follow.status == "accepted", participant_filter())
    )
    if target.id != viewer.id:
        # Perfil privado nao aparece nas listas dos outros; o dono ve todos os seus vinculos
        # (senao nao poderia ver nem bloquear quem o segue e ficou privado depois).
        query = query.where(User.profile_visibility != "private")
    if apply_viewer_blocks:
        hidden = await blocked_ids(session, viewer.id)
        if hidden:
            query = query.where(User.id.not_in(hidden))
    return query


async def _count_connections(
    session: AsyncSession,
    viewer: User,
    target: User,
    direction: Literal["followers", "following"],
    *,
    lists_visible: bool,
) -> int:
    """Quem ve as listas recebe o tamanho delas; os outros, um total igual para todo visitante."""
    query = await _connections_query(
        session, viewer, target, direction, apply_viewer_blocks=lists_visible
    )
    return await session.scalar(select(func.count()).select_from(query.subquery()))


async def list_connections(
    session: AsyncSession,
    viewer: User,
    username: str,
    *,
    direction: Literal["followers", "following"],
    cursor: str | None,
) -> tuple[list[User], str | None]:
    """Seguidores ou seguindo de um perfil visivel ao visitante, so vinculos aceitos."""
    target = await visible_profile(session, viewer, username)
    if not await _lists_visible(session, viewer, target):
        raise HTTPException(status.HTTP_404_NOT_FOUND, PROFILE_NOT_FOUND)

    query = await _connections_query(session, viewer, target, direction)
    if cursor is not None:
        before_at, before_id = decode_cursor(cursor)
        query = query.where(tuple_(Follow.created_at, User.id) < tuple_(before_at, before_id))
    query = query.order_by(Follow.created_at.desc(), User.id.desc()).limit(PAGE_SIZE + 1)
    rows = (await session.execute(query)).all()
    page = rows[:PAGE_SIZE]
    next_cursor = None
    if len(rows) > PAGE_SIZE:
        last_user, last_at = page[-1]
        next_cursor = encode_cursor(last_at, last_user.id)
    return [user for user, _ in page], next_cursor


async def _follow_status(session: AsyncSession, follower_id: UUID, followee_id: UUID) -> str | None:
    return await session.scalar(
        select(Follow.status).where(
            Follow.follower_id == follower_id, Follow.followee_id == followee_id
        )
    )


async def public_profile(session: AsyncSession, viewer: User, username: str) -> dict:
    """Perfil publico (campos de `PublicProfile`). 404 em qualquer recusa, sem revelar nada."""
    target = await visible_profile(session, viewer, username)
    is_self = target.id == viewer.id
    if is_self:
        following, follows_me, blocked_by_me = "none", False, False
    else:
        following = await _follow_status(session, viewer.id, target.id) or "none"
        follows_me = await _follow_status(session, target.id, viewer.id) == "accepted"
        blocked_by_me = (
            await session.scalar(
                select(Block.blocker_id).where(
                    Block.blocker_id == viewer.id, Block.blocked_id == target.id
                )
            )
            is not None
        )
    lists_visible = await _lists_visible(session, viewer, target)
    return {
        "id": target.id,
        "username": target.username,
        "display_name": target.display_name,
        "bio": target.bio,
        "avatar_file_id": target.avatar_file_id,
        "interests": target.interests,
        "followers_count": await _count_connections(
            session, viewer, target, "followers", lists_visible=lists_visible
        ),
        "following_count": await _count_connections(
            session, viewer, target, "following", lists_visible=lists_visible
        ),
        # So os posts que ESTE visitante pode ver (o dono: os seus, inclusive em analise).
        "posts_count": await session.scalar(
            select(func.count())
            .select_from(Post)
            .where(Post.author_id == target.id, visible_posts(viewer))
        ),
        "relationship": {
            "following": following,
            "follows_me": follows_me,
            "blocked_by_me": blocked_by_me,
            "is_self": is_self,
        },
        "visibility": target.profile_visibility,
    }
