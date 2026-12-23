from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, UploadFile, status

from estudos.core.deps import CurrentUser, SessionDep
from estudos.core.ratelimit import rate_limit
from estudos.core.security import create_file_token, decode_file_token
from estudos.core.storage import get_storage
from estudos.modules.files import service
from estudos.modules.files.models import File
from estudos.modules.files.schemas import FileLink, FileOut

router = APIRouter(prefix="/files", tags=["files"])

_LINK_MINUTES = 5
# Envio e exclusao dividem o mesmo balde: apagar e reenviar em laco nao abre um segundo limite.
_upload_limit = rate_limit("upload", 30, 60)


@router.post(
    "",
    response_model=FileOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(_upload_limit)],
)
async def upload_file(file: UploadFile, user: CurrentUser, session: SessionDep):
    data = await service.read_upload(file)
    return await service.store_upload(session, get_storage(), user, data)


@router.delete(
    "/{file_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(_upload_limit)],
)
async def delete_file(file_id: UUID, user: CurrentUser, session: SessionDep):
    """Libera um arquivo enviado e nao usado. Em uso (material, foto, post): 409."""
    await service.delete_unused_file(session, get_storage(), user, file_id)


@router.get("/{file_id}/link", response_model=FileLink)
async def file_link(file_id: UUID, user: CurrentUser, session: SessionDep):
    record = await service.get_readable_file(session, user, file_id)
    token = create_file_token(record.id, minutes=_LINK_MINUTES)
    return FileLink(path=f"/files/{record.id}/content?token={token}", expires_in=_LINK_MINUTES * 60)


@router.get("/{file_id}/content")
async def file_content(file_id: UUID, session: SessionDep, token: str = ""):
    # Sem cabecalho de autorizacao: quem tem um link assinado para ESTE arquivo pode baixa-lo.
    if decode_file_token(token) != file_id:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Link invalido ou expirado")
    record = await session.get(File, file_id)
    if record is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Arquivo nao encontrado")
    try:
        data = await get_storage().get(record.storage_key)
    except FileNotFoundError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Arquivo nao encontrado") from None
    ext = record.storage_key.rsplit(".", 1)[-1]
    return Response(
        content=data,
        media_type=record.mime,
        headers={
            "Content-Disposition": f'inline; filename="arquivo.{ext}"',
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, no-store",
        },
    )
