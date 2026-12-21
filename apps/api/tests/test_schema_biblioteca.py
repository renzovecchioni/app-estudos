from uuid import uuid4

import pytest
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError

from estudos.core.db import SessionLocal
from estudos.modules.files.models import File
from estudos.modules.materials.models import Flashcard, Material
from estudos.modules.subjects.models import Subject
from estudos.modules.users.models import User


async def _user_id(email: str):
    async with SessionLocal() as s:
        return await s.scalar(select(User.id).where(User.email == email))


def _material(user_id, subject_id, **over):
    data = {"user_id": user_id, "subject_id": subject_id, "kind": "note", "title": "Resumo"}
    data.update(over)
    return Material(**data)


async def test_material_roundtrip(ana, catalog):
    uid = await _user_id("ana@example.com")
    async with SessionLocal() as s:
        s.add(
            _material(
                uid,
                catalog["subject_id"],
                kind="link",
                title="Aula",
                url="https://example.com/aula",
                body="anotacao",
            )
        )
        await s.commit()
    async with SessionLocal() as s:
        m = await s.scalar(select(Material))
        assert (m.kind, m.title, m.url, m.body) == (
            "link",
            "Aula",
            "https://example.com/aula",
            "anotacao",
        )
        assert m.file_id is None and m.created_at is not None


async def test_material_kind_check(ana, catalog):
    uid = await _user_id("ana@example.com")
    async with SessionLocal() as s:
        s.add(_material(uid, catalog["subject_id"], kind="video"))
        with pytest.raises(IntegrityError):
            await s.commit()


async def test_deleting_subject_cascades_materials_and_flashcards(ana):
    uid = await _user_id("ana@example.com")
    async with SessionLocal() as s:
        subject = Subject(name="Minha", owner_id=uid)
        s.add(subject)
        await s.flush()
        s.add(_material(uid, subject.id))
        s.add(Flashcard(user_id=uid, subject_id=subject.id, front="P(A|B)?", back="P(A∩B)/P(B)"))
        await s.commit()
        subject_id = subject.id
    async with SessionLocal() as s:
        await s.execute(delete(Subject).where(Subject.id == subject_id))
        await s.commit()
        assert await s.scalar(select(func.count()).select_from(Material)) == 0
        assert await s.scalar(select(func.count()).select_from(Flashcard)) == 0


async def test_file_set_null_on_delete(ana, catalog):
    uid = await _user_id("ana@example.com")
    async with SessionLocal() as s:
        f = File(
            owner_id=uid,
            storage_key=f"k/{uuid4()}",
            mime="application/pdf",
            size_bytes=10,
            sha256="0" * 64,
        )
        s.add(f)
        await s.flush()
        s.add(_material(uid, catalog["subject_id"], kind="pdf", title="Apostila", file_id=f.id))
        await s.commit()
        file_id = f.id
    async with SessionLocal() as s:
        await s.execute(delete(File).where(File.id == file_id))
        await s.commit()
        m = await s.scalar(select(Material))
        assert m is not None and m.file_id is None
