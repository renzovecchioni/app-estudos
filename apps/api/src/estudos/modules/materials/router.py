import logging
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, status
from sqlalchemy import delete, or_, select

from estudos.core.deps import CurrentUser, SessionDep
from estudos.core.storage import get_storage
from estudos.modules.files.models import File
from estudos.modules.files.service import in_use
from estudos.modules.materials.models import Flashcard, Material
from estudos.modules.materials.schemas import (
    FlashcardIn,
    FlashcardOut,
    Kind,
    MaterialIn,
    MaterialOut,
)
from estudos.modules.subjects.service import get_visible_subject

log = logging.getLogger(__name__)

router = APIRouter(tags=["materials"])

_MATERIAL_LIMIT = 100
_FLASHCARD_LIMIT = 500


@router.post("/materials", response_model=MaterialOut, status_code=status.HTTP_201_CREATED)
async def create_material(body: MaterialIn, user: CurrentUser, session: SessionDep):
    await get_visible_subject(session, user, body.subject_id)
    if body.file_id is not None:
        # FOR UPDATE: duas requisicoes com o mesmo arquivo nao passam juntas pela checagem de uso.
        file = await session.scalar(select(File).where(File.id == body.file_id).with_for_update())
        if file is None or file.owner_id != user.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Arquivo nao encontrado")
        wanted = "application/pdf" if body.kind == "pdf" else "image/"
        if not file.mime.startswith(wanted):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, "O arquivo nao e do tipo escolhido"
            )
        # Material, foto de perfil ou anexo de post: apagar o material apagaria o arquivo.
        if await session.scalar(select(File.id).where(File.id == file.id, in_use())):
            raise HTTPException(status.HTTP_409_CONFLICT, "Este arquivo ja esta em uso")
    material = Material(user_id=user.id, **body.model_dump())
    session.add(material)
    await session.commit()
    await session.refresh(material)
    return material


@router.get("/materials", response_model=list[MaterialOut])
async def list_materials(
    user: CurrentUser,
    session: SessionDep,
    subject_id: UUID | None = None,
    kind: Kind | None = None,
    q: str | None = Query(default=None, max_length=200),
):
    query = select(Material).where(Material.user_id == user.id)
    if subject_id is not None:
        query = query.where(Material.subject_id == subject_id)
    if kind is not None:
        query = query.where(Material.kind == kind)
    if q and q.strip():
        term = q.strip()
        # autoescape: `%`, `_` e `\` valem como texto, nao como curinga.
        query = query.where(
            or_(
                Material.title.icontains(term, autoescape=True),
                Material.body.icontains(term, autoescape=True),
            )
        )
    query = query.order_by(Material.created_at.desc(), Material.id.desc()).limit(_MATERIAL_LIMIT)
    return (await session.scalars(query)).all()


@router.delete("/materials/{material_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_material(material_id: UUID, user: CurrentUser, session: SessionDep):
    material = await session.get(Material, material_id)
    if material is None or material.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Material nao encontrado")
    file_id = material.file_id
    if file_id is not None:
        # A mesma trava de quem passa a referenciar um arquivo: so um dos dois vence.
        await session.scalar(select(File.id).where(File.id == file_id).with_for_update())
    await session.delete(material)
    await session.flush()
    storage_key = None
    if file_id is not None:
        # Dados antigos podem ter o mesmo arquivo em dois lugares: so sai o que ninguem mais usa.
        storage_key = await session.scalar(
            delete(File).where(File.id == file_id, ~in_use()).returning(File.storage_key)
        )
    await session.commit()
    if storage_key is not None:
        try:
            await get_storage().delete(storage_key)
        except Exception:  # a exclusao ja valeu; bytes orfaos sao limpos depois
            log.exception("nao foi possivel apagar os bytes de %s", storage_key)


@router.post("/flashcards", response_model=FlashcardOut, status_code=status.HTTP_201_CREATED)
async def create_flashcard(body: FlashcardIn, user: CurrentUser, session: SessionDep):
    await get_visible_subject(session, user, body.subject_id)
    card = Flashcard(user_id=user.id, **body.model_dump())
    session.add(card)
    await session.commit()
    await session.refresh(card)
    return card


@router.get("/flashcards", response_model=list[FlashcardOut])
async def list_flashcards(
    user: CurrentUser,
    session: SessionDep,
    subject_id: UUID | None = None,
    q: str | None = Query(default=None, max_length=200),
):
    query = select(Flashcard).where(Flashcard.user_id == user.id)
    if subject_id is not None:
        query = query.where(Flashcard.subject_id == subject_id)
    if q and q.strip():
        term = q.strip()
        query = query.where(
            or_(
                Flashcard.front.icontains(term, autoescape=True),
                Flashcard.back.icontains(term, autoescape=True),
            )
        )
    query = query.order_by(Flashcard.created_at.desc(), Flashcard.id.desc()).limit(_FLASHCARD_LIMIT)
    return (await session.scalars(query)).all()


@router.delete("/flashcards/{card_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_flashcard(card_id: UUID, user: CurrentUser, session: SessionDep):
    card = await session.get(Flashcard, card_id)
    if card is None or card.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Cartao nao encontrado")
    await session.delete(card)
    await session.commit()
