from uuid import UUID

from sqlalchemy import and_, delete, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.modules.profiles.models import Block, Follow


async def blocked_ids(session: AsyncSession, user_id: UUID) -> set[UUID]:
    """Quem eu bloqueei e quem me bloqueou (o bloqueio vale nos dois sentidos)."""
    rows = await session.execute(
        select(Block.blocker_id, Block.blocked_id).where(
            or_(Block.blocker_id == user_id, Block.blocked_id == user_id)
        )
    )
    return {other for pair in rows for other in pair if other != user_id}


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


async def unblock(session: AsyncSession, blocker_id: UUID, blocked_id: UUID) -> None:
    await session.execute(
        delete(Block).where(Block.blocker_id == blocker_id, Block.blocked_id == blocked_id)
    )
    await session.flush()
