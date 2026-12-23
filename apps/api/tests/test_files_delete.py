"""DELETE /files/{id}: o dono apaga o arquivo que ainda nao usou (libera a cota de nao usados)."""

import asyncio
import logging
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from estudos.core.db import SessionLocal
from estudos.core.storage import get_storage
from estudos.modules.files import router as files_router
from estudos.modules.files import service
from estudos.modules.files.models import File
from estudos.modules.materials.models import Material
from estudos.modules.social.models import PostAttachment
from estudos.modules.users.models import User
from tests import imagens as im
from tests.conftest import auth
from tests.test_files import _upload
from tests.test_follows import make_user

PNG = im.make_png()
NOT_FOUND = {"detail": "Arquivo nao encontrado"}


async def _png(client, who) -> str:
    r = await _upload(client, who, PNG, "a.png", "image/png")
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _row(file_id: str) -> File | None:
    async with SessionLocal() as s:
        return await s.get(File, UUID(file_id))


async def _delete(client, who, file_id: str):
    return await client.delete(f"/files/{file_id}", headers=auth(who))


async def _member(client, name="ana") -> dict:
    return await make_user(client, name, "public")


async def _post_with(client, who, file_id: str):
    return await client.post(
        "/posts",
        json={"kind": "text", "body": "foto", "visibility": "public",
              "attachment_file_ids": [file_id]},
        headers=auth(who),
    )  # fmt: skip


async def _material_with(client, who, subject_id, file_id: str):
    return await client.post(
        "/materials",
        json={"subject_id": str(subject_id), "kind": "pdf", "title": "Aula", "file_id": file_id},
        headers=auth(who),
    )


class SpyStorage:
    """Embrulha o storage real: registra os `delete` e pode falhar neles."""

    def __init__(self, fail: bool = False) -> None:
        self._real = get_storage()
        self.fail = fail
        self.deleted: list[str] = []

    async def delete(self, key: str) -> None:
        self.deleted.append(key)
        if self.fail:
            raise OSError("disco indisponivel")
        await self._real.delete(key)

    def __getattr__(self, name):
        return getattr(self._real, name)


@pytest.fixture
def spy(monkeypatch) -> SpyStorage:
    storage = SpyStorage()
    monkeypatch.setattr(files_router, "get_storage", lambda: storage)
    return storage


@pytest.fixture
def slow_commit(monkeypatch):
    """Alarga a janela entre ler/checar e gravar: sem a trava, a corrida acontece sempre."""
    original = AsyncSession.commit

    async def commit(self):
        await asyncio.sleep(0.15)
        await original(self)

    monkeypatch.setattr(AsyncSession, "commit", commit)


# --- regras basicas -------------------------------------------------------------------------


async def test_owner_deletes_unused_file_row_and_bytes(client, ana):
    file_id = await _png(client, ana)
    key = (await _row(file_id)).storage_key
    assert await get_storage().exists(key)
    r = await _delete(client, ana, file_id)
    assert r.status_code == 204 and r.content == b""
    assert await _row(file_id) is None
    assert not await get_storage().exists(key)
    link = await client.get(f"/files/{file_id}/link", headers=auth(ana))
    assert link.status_code == 404


async def test_requires_login(client):
    assert (await client.delete(f"/files/{uuid4()}")).status_code == 401


async def test_bad_id_is_422(client, ana):
    assert (await client.delete("/files/not-a-uuid", headers=auth(ana))).status_code == 422


async def test_other_users_file_is_404_identical_to_missing_and_untouched(client, ana, bia):
    file_id = await _png(client, bia)
    key = (await _row(file_id)).storage_key
    other = await _delete(client, ana, file_id)
    missing = await _delete(client, ana, str(uuid4()))
    assert other.status_code == missing.status_code == 404
    assert other.json() == missing.json() == NOT_FOUND
    assert await _row(file_id) is not None and await get_storage().exists(key)
    link = await client.get(f"/files/{file_id}/link", headers=auth(bia))
    assert link.status_code == 200


async def test_file_used_by_material_is_409_and_nothing_is_deleted(client, ana, catalog):
    file_id = (await _upload(client, ana)).json()["id"]
    assert (await _material_with(client, ana, catalog["subject_id"], file_id)).status_code == 201
    key = (await _row(file_id)).storage_key
    r = await _delete(client, ana, file_id)
    assert r.status_code == 409 and r.json() == {"detail": "Arquivo em uso"}
    assert await _row(file_id) is not None and await get_storage().exists(key)
    assert (await client.get(f"/files/{file_id}/link", headers=auth(ana))).status_code == 200
    async with SessionLocal() as s:
        assert await s.scalar(select(func.count()).select_from(Material)) == 1


async def test_file_attached_to_a_post_is_409(client):
    ana = await _member(client)
    file_id = await _png(client, ana)
    assert (await _post_with(client, ana, file_id)).status_code == 201
    key = (await _row(file_id)).storage_key
    r = await _delete(client, ana, file_id)
    assert r.status_code == 409 and r.json() == {"detail": "Arquivo em uso"}
    assert await _row(file_id) is not None and await get_storage().exists(key)
    async with SessionLocal() as s:
        assert await s.scalar(select(func.count()).select_from(PostAttachment)) == 1


async def test_current_avatar_is_409_but_a_replaced_avatar_can_be_deleted(client):
    ana = await _member(client)
    old, new = await _png(client, ana), await _png(client, ana)
    for file_id in (old, new):
        r = await client.put("/me/avatar", json={"file_id": file_id}, headers=auth(ana))
        assert r.status_code == 200, r.text
    r = await _delete(client, ana, new)
    assert r.status_code == 409 and r.json() == {"detail": "Arquivo em uso"}
    assert await _row(new) is not None
    old_key = (await _row(old)).storage_key
    assert (await _delete(client, ana, old)).status_code == 204
    assert await _row(old) is None and not await get_storage().exists(old_key)
    me = (await client.get("/me", headers=auth(ana))).json()
    assert me["avatar_file_id"] == new


async def test_storage_failure_still_answers_204_and_logs(client, ana, spy, caplog):
    file_id = await _png(client, ana)
    key = (await _row(file_id)).storage_key
    spy.fail = True
    with caplog.at_level(logging.ERROR):
        r = await _delete(client, ana, file_id)
    assert r.status_code == 204
    assert await _row(file_id) is None  # a linha ja saiu do banco e do teto
    assert spy.deleted == [key]
    assert key in caplog.text and "disco indisponivel" in caplog.text


async def test_bytes_are_deleted_only_after_the_commit(client, ana, spy, monkeypatch):
    file_id = await _png(client, ana)
    key = (await _row(file_id)).storage_key
    seen: dict = {}
    original = AsyncSession.commit

    async def commit(self):
        seen.setdefault("deleted_before_commit", list(spy.deleted))  # 1o commit
        await original(self)

    monkeypatch.setattr(AsyncSession, "commit", commit)
    assert (await _delete(client, ana, file_id)).status_code == 204
    assert seen["deleted_before_commit"] == [] and spy.deleted == [key]


# --- cota e limite de requisicoes -----------------------------------------------------------


async def test_delete_frees_the_unattached_cap(client, ana):
    ids = [await _png(client, ana) for _ in range(service.MAX_UNATTACHED)]
    over = await _upload(client, ana, PNG, "a.png", "image/png")
    assert over.status_code == 429
    assert (await _delete(client, ana, ids[0])).status_code == 204
    assert (await _upload(client, ana, PNG, "a.png", "image/png")).status_code == 201
    assert (await _upload(client, ana, PNG, "a.png", "image/png")).status_code == 429


async def test_delete_shares_the_upload_rate_limit_bucket(client, ana, monkeypatch):
    monkeypatch.setattr(service, "MAX_UNATTACHED", 1000)
    for _ in range(29):
        assert (await _upload(client, ana)).status_code == 201
    assert (await _delete(client, ana, str(uuid4()))).status_code == 404  # 30a chamada do balde
    r = await _delete(client, ana, str(uuid4()))
    assert r.status_code == 429 and "Retry-After" in r.headers


# --- concorrencia ---------------------------------------------------------------------------


async def test_two_concurrent_deletes_delete_once(client, ana, spy, slow_commit):
    file_id = await _png(client, ana)
    results = await asyncio.gather(*[_delete(client, ana, file_id) for _ in range(2)])
    assert sorted(r.status_code for r in results) == [204, 404], [r.text for r in results]
    assert await _row(file_id) is None
    assert len(spy.deleted) == 1  # os bytes saem uma unica vez


@pytest.mark.parametrize("delete_first", [True, False], ids=["delete-first", "post-first"])
async def test_delete_racing_a_post_never_leaves_a_dangling_attachment(
    client, slow_commit, delete_first
):
    ana = await _member(client)
    file_id = await _png(client, ana)
    delete, post = _delete(client, ana, file_id), _post_with(client, ana, file_id)
    first, second = await asyncio.gather(*([delete, post] if delete_first else [post, delete]))
    deleted, posted = (first, second) if delete_first else (second, first)
    assert deleted.status_code in (204, 409) and posted.status_code in (201, 404), (
        deleted.text,
        posted.text,
    )
    async with SessionLocal() as s:
        attachments = await s.scalar(select(func.count()).select_from(PostAttachment))
    if deleted.status_code == 409:
        assert posted.status_code == 201 and attachments == 1
        assert await _row(file_id) is not None
    else:
        assert posted.status_code == 404 and attachments == 0
        assert await _row(file_id) is None


@pytest.mark.parametrize("delete_first", [True, False], ids=["delete-first", "avatar-first"])
async def test_delete_racing_an_avatar_change_never_returns_500(client, slow_commit, delete_first):
    ana = await _member(client)
    file_id = await _png(client, ana)
    delete = _delete(client, ana, file_id)
    avatar = client.put("/me/avatar", json={"file_id": file_id}, headers=auth(ana))
    jobs = [delete, avatar] if delete_first else [avatar, delete]
    first, second = await asyncio.gather(*jobs)
    deleted, avatared = (first, second) if delete_first else (second, first)
    assert deleted.status_code in (204, 409) and avatared.status_code in (200, 404), (
        deleted.text,
        avatared.text,
    )
    async with SessionLocal() as s:
        owner = await s.scalar(select(User).where(User.username == "ana"))
    if deleted.status_code == 409:
        assert avatared.status_code == 200 and owner.avatar_file_id == UUID(file_id)
        assert await _row(file_id) is not None
    else:
        assert avatared.status_code == 404 and owner.avatar_file_id is None
        assert await _row(file_id) is None


@pytest.mark.parametrize("delete_first", [True, False], ids=["delete-first", "material-first"])
async def test_delete_racing_a_material_never_returns_500(client, ana, catalog, slow_commit,
                                                          delete_first):  # fmt: skip
    file_id = (await _upload(client, ana)).json()["id"]
    delete = _delete(client, ana, file_id)
    material = _material_with(client, ana, catalog["subject_id"], file_id)
    jobs = [delete, material] if delete_first else [material, delete]
    first, second = await asyncio.gather(*jobs)
    deleted, created = (first, second) if delete_first else (second, first)
    assert deleted.status_code in (204, 409) and created.status_code in (201, 404), (
        deleted.text,
        created.text,
    )
    async with SessionLocal() as s:
        materials = await s.scalar(select(func.count()).select_from(Material))
    if deleted.status_code == 409:
        assert created.status_code == 201 and materials == 1
        assert await _row(file_id) is not None
    else:
        assert created.status_code == 404 and materials == 0
        assert await _row(file_id) is None
