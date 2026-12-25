"""Rotas de gravação de aula. Todas exigem o consentimento de IA ativo (`ConsentedUser`)."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Form, Response, UploadFile, status

from estudos.core.deps import SessionDep
from estudos.core.ratelimit import rate_limit
from estudos.modules.ai import recordings, summarize, transcription
from estudos.modules.ai.consent import ConsentedUser
from estudos.modules.ai.deps import LLMDep, StorageDep, TranscriberDep
from estudos.modules.ai.schemas import (
    MAX_DURATION_MS,
    GenerationSavedOut,
    RecordingDetail,
    RecordingIn,
    RecordingNotesIn,
    RecordingOutputPatch,
    RecordingPage,
    RecordingPatch,
    RecordingSaveIn,
    TranscriptPage,
)

router = APIRouter(prefix="/recordings", tags=["recordings"])

_write_limit = Depends(rate_limit("recording_write", 60, 60))
_upload_limit = Depends(rate_limit("recording_upload", 5, 60))


@router.post(
    "",
    response_model=RecordingDetail,
    status_code=status.HTTP_201_CREATED,
    dependencies=[_write_limit],
)
async def create_recording(
    body: RecordingIn, user: ConsentedUser, session: SessionDep, _transcriber: TranscriberDep
):
    """Cadastra a gravação antes de começar a gravar. Sem transcrição disponível, 503."""
    # `_transcriber` só confere se há transcrição: quem a chama é o worker.
    return await recordings.create(session, user, body)


@router.get("", response_model=RecordingPage)
async def list_recordings(user: ConsentedUser, session: SessionDep, cursor: str | None = None):
    return await recordings.list_recordings(session, user, cursor)


@router.get("/{recording_id}", response_model=RecordingDetail)
async def get_recording(recording_id: UUID, user: ConsentedUser, session: SessionDep):
    return await recordings.get_owned(session, user, recording_id)


@router.patch("/{recording_id}", response_model=RecordingDetail, dependencies=[_write_limit])
async def edit_recording(
    recording_id: UUID, body: RecordingPatch, user: ConsentedUser, session: SessionDep
):
    """Muda o título ou a retenção. O prazo de exclusão conta a partir do envio do áudio."""
    return await recordings.edit(session, user, recording_id, body)


@router.put("/{recording_id}/notes", response_model=RecordingDetail, dependencies=[_write_limit])
async def put_notes(
    recording_id: UUID, body: RecordingNotesIn, user: ConsentedUser, session: SessionDep
):
    """Substitui as notas da aula. Só antes do envio do áudio (409 depois)."""
    return await recordings.put_notes(session, user, recording_id, body.notes)


@router.post(
    "/{recording_id}/audio",
    response_model=RecordingDetail,
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=[_upload_limit],
)
async def upload_audio(
    recording_id: UUID,
    file: UploadFile,
    duration_ms: Annotated[int, Form(ge=1, le=MAX_DURATION_MS)],
    user: ConsentedUser,
    session: SessionDep,
    storage: StorageDep,
):
    """Envia o áudio, uma vez só, e põe a transcrição na fila. Até 40 MiB e 120 minutos."""
    return await recordings.upload_audio(session, storage, user, recording_id, file, duration_ms)


@router.get("/{recording_id}/transcript", response_model=TranscriptPage)
async def get_transcript(
    recording_id: UUID, user: ConsentedUser, session: SessionDep, cursor: str | None = None
):
    """Os trechos transcritos, em ordem. 409 enquanto a transcrição não começou."""
    return await transcription.get_transcript(session, user, recording_id, cursor)


@router.patch("/{recording_id}/output", response_model=RecordingDetail, dependencies=[_write_limit])
async def edit_output(
    recording_id: UUID, body: RecordingOutputPatch, user: ConsentedUser, session: SessionDep
):
    """Corrige o resumo, enviado inteiro. Só com a gravação pronta (409)."""
    return await summarize.edit_output(session, user, recording_id, body.output)


@router.post("/{recording_id}/save", response_model=GenerationSavedOut, dependencies=[_write_limit])
async def save_recording(
    recording_id: UUID, body: RecordingSaveIn, user: ConsentedUser, session: SessionDep
):
    """Salva as partes escolhidas em uma matéria, uma vez só por matéria (409 depois)."""
    return await summarize.save(session, user, recording_id, body)


@router.post(
    "/{recording_id}/retry",
    response_model=RecordingDetail,
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=[_upload_limit],
)
async def retry_recording(
    recording_id: UUID, user: ConsentedUser, session: SessionDep, _llm: LLMDep
):
    """Tenta de novo o que falhou e gasta cota outra vez. A transcrição pronta é reaproveitada."""
    # `_llm` só confere se há IA: quem a chama é o worker.
    return await recordings.retry(session, user, recording_id)


@router.delete(
    "/{recording_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[_write_limit]
)
async def delete_recording(
    recording_id: UUID, user: ConsentedUser, session: SessionDep, storage: StorageDep
):
    """Apaga a gravação, o áudio e a transcrição. O que já foi salvo na matéria fica."""
    await recordings.remove(session, storage, user, recording_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
