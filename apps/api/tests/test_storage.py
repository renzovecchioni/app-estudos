import pytest
from sqlalchemy.exc import IntegrityError

from estudos.core.db import SessionLocal
from estudos.core.storage import LocalDiskStorage, validate_key
from estudos.modules.files.models import File
from tests.conftest import auth


@pytest.fixture
def storage(tmp_path):
    return LocalDiskStorage(tmp_path / "root")


async def test_put_get_roundtrip_creates_subfolders(storage, tmp_path):
    await storage.put("u1/doc.pdf", b"abc")
    assert await storage.get("u1/doc.pdf") == b"abc"
    assert (tmp_path / "root" / "u1" / "doc.pdf").read_bytes() == b"abc"


async def test_get_missing_raises(storage):
    with pytest.raises(FileNotFoundError):
        await storage.get("nada.txt")


async def test_delete_is_idempotent_and_exists(storage):
    await storage.put("a.txt", b"x")
    assert await storage.exists("a.txt") is True
    await storage.delete("a.txt")
    await storage.delete("a.txt")
    assert await storage.exists("a.txt") is False


async def test_put_overwrites(storage):
    await storage.put("a.txt", b"um")
    await storage.put("a.txt", b"dois")
    assert await storage.get("a.txt") == b"dois"


BAD_KEYS = [
    "../x",
    "a/../../x",
    "/etc/passwd",
    "",
    "a//b",
    "a\\b",
    "a b",
    "x" * 300,
    ".hidden/../x",
    "a/./b",
    "a/.",
    "./a",
]


@pytest.mark.parametrize("key", BAD_KEYS)
async def test_invalid_keys_rejected(storage, tmp_path, key):
    for call in (
        lambda: storage.put(key, b"x"),
        lambda: storage.get(key),
        lambda: storage.delete(key),
        lambda: storage.exists(key),
    ):
        with pytest.raises(ValueError):
            await call()
    assert not (tmp_path / "x").exists()


def test_validate_key_accepts_normal_keys():
    assert validate_key("u1/2026/doc-1_v2.pdf") == "u1/2026/doc-1_v2.pdf"


async def test_file_row_persists_and_key_is_unique(client, ana):
    me = (await client.get("/me", headers=auth(ana))).json()
    async with SessionLocal() as s:
        s.add(
            File(
                owner_id=me["id"],
                storage_key="u/a.pdf",
                mime="application/pdf",
                size_bytes=3,
                sha256="0" * 64,
            )
        )
        await s.commit()
    async with SessionLocal() as s:
        s.add(
            File(
                owner_id=me["id"],
                storage_key="u/a.pdf",
                mime="application/pdf",
                size_bytes=3,
                sha256="1" * 64,
            )
        )
        with pytest.raises(IntegrityError):
            await s.commit()
