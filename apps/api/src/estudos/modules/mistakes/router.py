from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import select

from estudos.core.deps import CurrentUser, SessionDep
from estudos.modules.attempts.models import Attempt
from estudos.modules.mistakes.models import Mistake
from estudos.modules.mistakes.schemas import MistakeConfirmIn, MistakeOut
from estudos.modules.subjects.models import Topic

router = APIRouter(prefix="/mistakes", tags=["mistakes"])

_BASE = (
    select(Mistake, Topic.name, Attempt.question_id)
    .join(Topic, Mistake.topic_id == Topic.id)
    .join(Attempt, Mistake.attempt_id == Attempt.id)
)


def _out(m: Mistake, topic_name: str, question_id: UUID) -> MistakeOut:
    return MistakeOut(
        id=m.id,
        attempt_id=m.attempt_id,
        question_id=question_id,
        topic_id=m.topic_id,
        topic_name=topic_name,
        note=m.note,
        confirmed_at=m.confirmed_at,
        created_at=m.created_at,
    )


@router.get("", response_model=list[MistakeOut])
async def list_mistakes(user: CurrentUser, session: SessionDep, only_unconfirmed: bool = False):
    stmt = _BASE.where(Mistake.user_id == user.id).order_by(Mistake.created_at.desc())
    if only_unconfirmed:
        stmt = stmt.where(Mistake.confirmed_at.is_(None))
    return [_out(*row) for row in (await session.execute(stmt)).all()]


@router.post("/{mistake_id}/confirm", response_model=MistakeOut)
async def confirm_mistake(
    mistake_id: UUID, body: MistakeConfirmIn, user: CurrentUser, session: SessionDep
):
    row = (
        await session.execute(
            _BASE.where(Mistake.id == mistake_id, Mistake.user_id == user.id).with_for_update(
                of=Mistake
            )
        )
    ).first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Erro nao encontrado")
    mistake, topic_name, question_id = row
    mistake.confirmed_at = datetime.now(UTC)
    if body.note is not None:
        mistake.note = body.note
    await session.flush()
    return _out(mistake, topic_name, question_id)
