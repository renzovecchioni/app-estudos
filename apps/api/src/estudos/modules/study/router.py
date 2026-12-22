from fastapi import APIRouter, Depends, Response, status
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

from estudos.core.deps import CurrentUser, SessionDep
from estudos.core.ratelimit import rate_limit
from estudos.modules.activity.service import record_study
from estudos.modules.study.models import StudySession
from estudos.modules.study.schemas import StudySessionIn, StudySessionOut
from estudos.modules.subjects.service import get_visible_subject

router = APIRouter(prefix="/study-sessions", tags=["study"])


@router.post(
    "",
    response_model=StudySessionOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(rate_limit("study", 60, 60))],
)
async def create_study_session(
    body: StudySessionIn, user: CurrentUser, session: SessionDep, response: Response
):
    """Registra o tempo estudado. Reenviar o mesmo `client_id` devolve a sessao original (200)."""
    await get_visible_subject(session, user, body.subject_id)
    created_id = await session.scalar(
        insert(StudySession)
        .values(
            user_id=user.id,
            subject_id=body.subject_id,
            started_at=body.started_at,
            ended_at=body.ended_at,
            studied_seconds=body.studied_seconds,
            client_id=body.client_id,
            method=body.method,
            goal=body.goal,
            planned_seconds=body.planned_seconds,
            interruptions=body.interruptions,
        )
        .on_conflict_do_nothing(constraint="study_sessions_user_id_client_id_key")
        .returning(StudySession.id)
    )
    if created_id is None:
        response.status_code = status.HTTP_200_OK
    else:  # reenvio (200) nao soma de novo
        await record_study(session, user, body.started_at, body.studied_seconds)
    return await session.scalar(
        select(StudySession).where(
            StudySession.user_id == user.id, StudySession.client_id == body.client_id
        )
    )
