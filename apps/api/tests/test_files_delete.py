"""DELETE /files/{id} (o dono apaga o arquivo que ainda nao usou) e a varredura periodica dos
arquivos que ninguem usa."""

import asyncio
import logging
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import String, cast, func, or_, select, update
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import operators, visitors

from estudos import worker
from estudos.core.db import Base, SessionLocal
from estudos.core.storage import get_storage
from estudos.modules.ai.models import AiMessageFile, Recording
from estudos.modules.communities.models import Community, Message, MessageAttachment
from estudos.modules.files import router as files_router
from estudos.modules.files import service
from estudos.modules.files.models import File
from estudos.modules.materials.models import Material
from estudos.modules.social.models import Post, PostAttachment
from estudos.modules.users.models import User
from tests import imagens as im
from tests.conftest import auth
from tests.test_ai_attachments import _attach_to_new_message, make_file
from tests.test_communities import created
from tests.test_files import _upload
from tests.test_follows import make_user
from tests.test_messages import sent
from tests.test_recordings import _consented, _uploaded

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


# --- varredura de orfaos --------------------------------------------------------------------


async def _age(*file_ids: str, hours: float = 25) -> None:
    async with SessionLocal() as s:
        await s.execute(
            update(File)
            .where(File.id.in_([UUID(str(i)) for i in file_ids]))
            .values(created_at=datetime.now(UTC) - timedelta(hours=hours))
        )
        await s.commit()


async def _sweep(storage=None) -> int:
    return await service.sweep_unused_files(
        SessionLocal, storage or get_storage(), datetime.now(UTC)
    )


async def _old_png(client, who) -> str:
    file_id = await _png(client, who)
    await _age(file_id)
    return file_id


async def _count(model) -> int:
    async with SessionLocal() as s:
        return await s.scalar(select(func.count()).select_from(model))


async def test_sweep_removes_old_unused_file_and_bytes(client, ana):
    file_id = await _old_png(client, ana)
    key = (await _row(file_id)).storage_key
    assert await _sweep() == 1
    assert await _row(file_id) is None
    assert not await get_storage().exists(key)
    assert await _sweep() == 0


async def test_sweep_keeps_recent_file(client, ana):
    now_uploaded, almost = await _png(client, ana), await _png(client, ana)
    await _age(almost, hours=23.9)
    assert await _sweep() == 0
    for file_id in (now_uploaded, almost):
        assert await get_storage().exists((await _row(file_id)).storage_key)


def _file_references() -> set[str]:
    """Toda coluna do banco com FK para `files.id`, como `tabela.coluna`."""
    return {
        f"{table.name}.{fk.parent.name}"
        for table in Base.metadata.tables.values()
        for fk in table.foreign_keys
        if fk.column.table.name == "files"
    }


def test_every_foreign_key_to_files_is_covered_by_in_use():
    """FK nova para `files.id` fora de `in_use` faria a varredura apagar arquivo em uso, e com
    CASCADE ou SET NULL a referencia sumiria sem erro."""
    covered = set()
    for node in visitors.iterate(service.in_use()):
        if getattr(node, "operator", None) is operators.eq:
            sides = {f"{c.table.name}.{c.name}" for c in (node.left, node.right)}
            assert "files.id" in sides
            covered |= sides - {"files.id"}
    assert covered == _file_references()


async def _use_everywhere(client, subject_id) -> dict[str, str]:
    """Um arquivo em cada lugar que aceita arquivo: `tabela.coluna` -> id."""
    ana = await _consented(client, "ana", visibility="public")
    files = {}

    files["materials.file_id"] = (await _upload(client, ana)).json()["id"]
    r = await _material_with(client, ana, subject_id, files["materials.file_id"])
    assert r.status_code == 201, r.text

    files["users.avatar_file_id"] = await _png(client, ana)
    r = await client.put(
        "/me/avatar", json={"file_id": files["users.avatar_file_id"]}, headers=auth(ana)
    )
    assert r.status_code == 200, r.text

    files["post_attachments.file_id"] = await _png(client, ana)
    r = await _post_with(client, ana, files["post_attachments.file_id"])
    assert r.status_code == 201, r.text

    files["communities.image_file_id"] = await _png(client, ana)
    community = await created(client, ana, image_file_id=files["communities.image_file_id"])

    files["message_attachments.file_id"] = await _png(client, ana)
    channels = await client.get(f"/communities/{community['id']}/channels", headers=auth(ana))
    await sent(
        client, ana, channels.json()[0]["id"], "foto",
        attachment_file_ids=[files["message_attachments.file_id"]],
    )  # fmt: skip

    files["ai_message_files.file_id"] = await _png(client, ana)
    await _attach_to_new_message(UUID(ana["id"]), UUID(files["ai_message_files.file_id"]))

    recording = await _uploaded(client, ana)
    async with SessionLocal() as s:
        row = await s.get(Recording, UUID(recording))
        files["recordings.audio_file_id"] = str(row.audio_file_id)
    return files


@pytest.mark.parametrize("hidden", [False, True], ids=["visible", "soft-deleted"])
async def test_sweep_keeps_every_kind_of_use(client, catalog, fake_transcriber, hidden):
    files = await _use_everywhere(client, catalog["subject_id"])
    assert set(files) == _file_references()  # uso novo entra em `_use_everywhere`
    await _age(*files.values())
    if hidden:  # apagado logicamente continua em uso
        async with SessionLocal() as s:
            for model in (Post, Community, Message):
                await s.execute(update(model).values(deleted_at=datetime.now(UTC)))
            await s.commit()
    assert await _sweep() == 0
    for use, file_id in files.items():
        row = await _row(file_id)
        assert row is not None and await get_storage().exists(row.storage_key), use
    for model in (Material, PostAttachment, MessageAttachment, AiMessageFile, Recording):
        assert await _count(model) == 1, model
    async with SessionLocal() as s:
        avatar = await s.scalar(select(User.avatar_file_id))
        image = await s.scalar(select(Community.image_file_id))
    assert str(avatar) == files["users.avatar_file_id"]
    assert str(image) == files["communities.image_file_id"]


async def test_sweep_skips_locked_file(client, ana):
    locked, free = await _old_png(client, ana), await _old_png(client, ana)
    async with SessionLocal() as s:
        await s.scalar(select(File).where(File.id == UUID(locked)).with_for_update())
        assert await asyncio.wait_for(_sweep(), timeout=5) == 1  # nao espera a trava
        assert await _row(locked) is not None and await _row(free) is None
        await s.rollback()
    assert await _sweep() == 1
    assert await _row(locked) is None


async def test_sweep_rechecks_use_after_taking_the_lock(client, catalog, monkeypatch):
    """O post confirma DEPOIS do snapshot da busca e ANTES da trava: a busca ainda ve o arquivo
    como livre, a trava nao espera ninguem, e a FK CASCADE apagaria o anexo em silencio."""
    ana = await _member(client)
    file_id = await _old_png(client, ana)
    real, calls = service.in_use, []

    def slow_first_search():
        calls.append(1)
        if len(calls) > 1:
            return real()
        return or_(real(), cast(func.pg_sleep(1), String) != "")

    monkeypatch.setattr(service, "in_use", slow_first_search)
    sweep = asyncio.create_task(_sweep())
    await asyncio.sleep(0.3)
    posted = await _post_with(client, ana, file_id)
    assert posted.status_code == 201, posted.text
    assert not sweep.done()  # o post entrou mesmo durante a busca
    assert await sweep == 0
    row = await _row(file_id)
    assert row is not None and await get_storage().exists(row.storage_key)
    assert await _count(PostAttachment) == 1


@pytest.mark.parametrize("sweep_first", [True, False], ids=["sweep-first", "use-first"])
@pytest.mark.parametrize("use", ["post", "avatar", "material"])
async def test_sweep_racing_a_new_use_never_loses_the_reference(
    client, catalog, slow_commit, use, sweep_first
):
    ana = await _member(client)
    file_id = (await _upload(client, ana)).json()["id"] if use == "material" else None
    file_id = file_id or await _png(client, ana)
    await _age(file_id)

    async def attach():
        if use == "post":
            return await _post_with(client, ana, file_id)
        if use == "material":
            return await _material_with(client, ana, catalog["subject_id"], file_id)
        return await client.put("/me/avatar", json={"file_id": file_id}, headers=auth(ana))

    jobs = [_sweep(), attach()] if sweep_first else [attach(), _sweep()]
    results = await asyncio.gather(*jobs)
    removed, attached = results if sweep_first else reversed(results)
    async with SessionLocal() as s:
        used = await s.scalar(select(File.id).where(File.id == UUID(file_id), service.in_use()))
    if removed:
        assert attached.status_code == 404, attached.text
        assert await _row(file_id) is None
    else:
        assert attached.status_code in (200, 201), attached.text
        assert used is not None


async def test_sweep_goes_past_one_batch(monkeypatch):
    assert service.SWEEP_BATCH == 100
    monkeypatch.setattr(service, "SWEEP_BATCH", 2)
    async with SessionLocal() as s:
        user = User(email="lote@example.com", password_hash="x")
        s.add(user)
        await s.commit()
    ids = [await make_file(user.id, PNG, "image/png") for _ in range(5)]
    await _age(*ids)
    assert await _sweep() == 5
    assert await _count(File) == 0


async def test_sweep_deletes_bytes_only_after_the_commit(client, ana, monkeypatch):
    storage = SpyStorage()
    file_id = await _old_png(client, ana)
    key = (await _row(file_id)).storage_key

    async def broken(self):
        raise OperationalError("COMMIT", None, ConnectionError("caiu"))

    with monkeypatch.context() as m:
        m.setattr(AsyncSession, "commit", broken)
        with pytest.raises(OperationalError):
            await _sweep(storage)
    assert storage.deleted == []
    assert await _row(file_id) is not None and await get_storage().exists(key)
    assert await _sweep(storage) == 1
    assert storage.deleted == [key]


async def test_sweep_survives_a_storage_failure(client, ana, caplog):
    storage = SpyStorage(fail=True)
    ids = [await _old_png(client, ana) for _ in range(2)]
    with caplog.at_level(logging.ERROR):
        assert await _sweep(storage) == 2
    assert len(storage.deleted) == 2
    assert [await _row(i) for i in ids] == [None, None]
    assert "OSError" in caplog.text and "disco indisponivel" not in caplog.text


async def test_worker_maintenance_sweeps(client, ana):
    file_id, recent = await _old_png(client, ana), await _png(client, ana)
    await worker._maintain(SessionLocal, get_storage())
    assert await _row(file_id) is None and await _row(recent) is not None


async def test_worker_maintenance_survives_a_failed_sweep(monkeypatch, caplog):
    async def broken(*_):
        raise RuntimeError("TEXTO-DO-USUARIO")

    monkeypatch.setattr(worker, "sweep_unused_files", broken)
    with caplog.at_level(logging.DEBUG):
        await worker._maintain(SessionLocal, get_storage())
    assert "RuntimeError" in caplog.text and "TEXTO-DO-USUARIO" not in caplog.text
