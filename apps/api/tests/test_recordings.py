"""Gravação de aula: cadastro com consentimento, notas, envio do áudio, retenção e exclusão."""

import asyncio
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from sqlalchemy import event, func, select, update

from estudos.core.config import get_settings
from estudos.core.db import SessionLocal, engine
from estudos.core.jobs import Job
from estudos.core.ratelimit import reset_all
from estudos.core.storage import get_storage
from estudos.modules.ai import policy, quota
from estudos.modules.ai.consent import CONSENT_VERSION
from estudos.modules.ai.models import AiUsage, Recording, RecordingSegment
from estudos.modules.ai.providers import registry
from estudos.modules.ai.providers.base import ProviderUnavailable
from estudos.modules.files import service as files_service
from estudos.modules.files.models import File
from estudos.modules.users import clock
from tests import imagens as im
from tests.conftest import auth
from tests.test_follows import make_user

MIB = 1024 * 1024
MINUTE = 60_000
M4A = b"\x00\x00\x00\x1cftypM4A \x00\x00\x00\x00M4A mp42isom" + b"\x00" * 64
WEBM = b"\x1aE\xdf\xa3\x9fB\x86\x81\x01B\xf7\x81\x01B\xf2\x81\x04webm" + b"\x00" * 32
OGG = b"OggS\x00\x02" + b"\x00" * 40
WAV = b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00" + b"\x00" * 32
MP3_ID3 = b"ID3\x04\x00\x00\x00\x00\x00\x00" + b"\x00" * 32
MP3_RAW = b"\xff\xfb\x90\x64" + b"\x00" * 64
PNG = im.make_png()
AUDIOS = {
    "m4a": (M4A, "audio/mp4", "m4a"),
    "webm": (WEBM, "audio/webm", "webm"),
    "ogg": (OGG, "audio/ogg", "ogg"),
    "wav": (WAV, "audio/wav", "wav"),
    "mp3_id3": (MP3_ID3, "audio/mpeg", "mp3"),
    "mp3_raw": (MP3_RAW, "audio/mpeg", "mp3"),
}


# --- apoio ---------------------------------------------------------------------------------


async def _consented(client, name="ana", **kwargs) -> dict:
    who = await make_user(client, name, **kwargs)
    r = await client.put("/ai/consent", json={"accept": True}, headers=auth(who))
    assert r.status_code == 200, r.text
    r = await client.post("/subjects", json={"name": f"Física de {name}"}, headers=auth(who))
    assert r.status_code == 201, r.text
    return who | {"subject_id": r.json()["id"]}


@pytest.fixture
async def aluna(client, fake_transcriber):
    return await _consented(client)


async def _post(client, who, **body):
    base = {
        "subject_id": who["subject_id"],
        "consent_recording": True,
        "consent_version": CONSENT_VERSION,
    }
    body = {k: v for k, v in (base | body).items() if v is not ...}
    return await client.post("/recordings", json=body, headers=auth(who))


async def _create(client, who, **body) -> str:
    r = await _post(client, who, **body)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _upload(client, who, rid, data=M4A, duration_ms=50 * MINUTE, mime="audio/mp4"):
    return await client.post(
        f"/recordings/{rid}/audio",
        files={"file": ("aula.m4a", data, mime)},
        data={"duration_ms": str(duration_ms)},
        headers=auth(who),
    )


async def _uploaded(client, who, **kwargs) -> str:
    rid = await _create(client, who)
    r = await _upload(client, who, rid, **kwargs)
    assert r.status_code == 202, r.text
    return rid


async def _get(client, who, rid) -> dict:
    r = await client.get(f"/recordings/{rid}", headers=auth(who))
    assert r.status_code == 200, r.text
    return r.json()


async def _notes(client, who, rid, notes):
    return await client.put(f"/recordings/{rid}/notes", json={"notes": notes}, headers=auth(who))


async def _patch(client, who, rid, **body):
    return await client.patch(f"/recordings/{rid}", json=body, headers=auth(who))


async def _delete(client, who, rid):
    return await client.delete(f"/recordings/{rid}", headers=auth(who))


async def _count(model) -> int:
    async with SessionLocal() as s:
        return await s.scalar(select(func.count()).select_from(model))


async def _all(model) -> list:
    async with SessionLocal() as s:
        return list(await s.scalars(select(model).order_by(model.created_at)))


async def _exec(*statements) -> None:
    async with SessionLocal() as s:
        for statement in statements:
            await s.execute(statement)
        await s.commit()


async def _row(rid) -> Recording | None:
    async with SessionLocal() as s:
        return await s.get(Recording, UUID(rid))


def _stored(who) -> list[Path]:
    """Os arquivos do usuário que existem de fato no storage."""
    root = Path(os.environ["STORAGE_LOCAL_DIR"]) / who["id"]
    return [path for path in root.rglob("*") if path.is_file()]


async def _assert_nothing_stored(who, rid) -> None:
    assert _stored(who) == []
    assert await _count(File) == await _count(Job) == 0
    row = await _row(rid)
    assert (row.status, row.audio_file_id, row.duration_ms) == ("created", None, None)
    assert (row.delete_after, row.usage_id) == (None, None)


# --- criar ---------------------------------------------------------------------------------


async def test_create_requires_explicit_consent_and_records_time_and_version(client, aluna):
    before = datetime.now(UTC)
    r = await _post(client, aluna, title="  Cinemática  ")
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["title"] == "Cinemática" and body["status"] == "created"
    assert body["subject_id"] == aluna["subject_id"] and body["notes"] == []
    assert body["retention_days"] == 30
    assert body["duration_ms"] is body["delete_after"] is body["error_code"] is None
    row = await _row(body["id"])
    assert before <= row.consent_at <= datetime.now(UTC)
    assert row.consent_version == CONSENT_VERSION and row.language == "pt"
    assert await _get(client, aluna, body["id"]) == body
    assert await _count(AiUsage) == await _count(Job) == 0  # criar não gasta cota


@pytest.mark.parametrize("value", [False, ..., None, 1, "true"])
async def test_consent_false_or_missing_is_422(client, aluna, value):
    assert (await _post(client, aluna, consent_recording=value)).status_code == 422
    assert await _count(Recording) == 0


@pytest.mark.parametrize("version", ["2020-01", "", ..., None])
async def test_consent_to_another_text_version_is_422(client, aluna, version):
    assert (await _post(client, aluna, consent_version=version)).status_code == 422
    assert await _count(Recording) == 0


async def test_default_title_has_the_local_date(client, aluna, monkeypatch):
    # 01:30 UTC ainda é o dia anterior em São Paulo.
    monkeypatch.setattr(clock, "utcnow", lambda: datetime(2026, 12, 25, 1, 30, tzinfo=UTC))
    assert (await _post(client, aluna)).json()["title"] == "Aula de 24/12/2026"


@pytest.mark.parametrize("title", ["", "   ", "x" * 121, "a\x00b"])
async def test_bad_title_is_422(client, aluna, title):
    assert (await _post(client, aluna, title=title)).status_code == 422
    rid = await _create(client, aluna)
    assert (await _patch(client, aluna, rid, title=title)).status_code == 422


async def test_no_transcriber_is_503_and_creates_nothing(client, monkeypatch):
    who = await _consented(client)  # sem `fake_transcriber`
    monkeypatch.setattr(registry, "find_spec", lambda name: None)
    r = await _post(client, who)
    assert r.status_code == 503
    assert r.json() == {"detail": ProviderUnavailable.message}
    assert await _count(Recording) == 0


async def test_recording_rule_denied_is_403_and_changes_nothing(client, aluna, monkeypatch):
    rid = await _create(client, aluna)
    monkeypatch.setattr(policy, "can_record_lesson", lambda user: False)
    for r in (await _post(client, aluna), await _upload(client, aluna, rid)):
        assert r.status_code == 403
        assert r.json()["detail"] == {"code": "recording_not_allowed"}
    assert await _count(Recording) == 1
    await _assert_nothing_stored(aluna, rid)


async def test_every_route_requires_ai_consent(client, aluna):
    rid = await _create(client, aluna)
    assert (await client.delete("/ai/consent", headers=auth(aluna))).status_code == 204
    responses = [
        await _post(client, aluna),
        await client.get("/recordings", headers=auth(aluna)),
        await client.get(f"/recordings/{rid}", headers=auth(aluna)),
        await _patch(client, aluna, rid, title="Outro"),
        await _notes(client, aluna, rid, []),
        await _upload(client, aluna, rid),
        await _delete(client, aluna, rid),
    ]
    for r in responses:
        assert r.status_code == 403
        assert r.json() == {"detail": {"code": "consent_required"}}
    await _assert_nothing_stored(aluna, rid)


async def test_subject_must_belong_to_user(client, aluna):
    bia = await _consented(client, "bia")
    r = await _post(client, aluna, subject_id=bia["subject_id"])
    missing = await _post(client, aluna, subject_id=str(uuid4()))
    assert r.status_code == missing.status_code == 404
    assert r.json() == missing.json()
    assert await _count(Recording) == 0


async def test_catalog_subject_is_accepted(client, aluna, catalog):
    await _create(client, aluna, subject_id=catalog["subject_id"])


@pytest.mark.parametrize("days", [7, 30, 90])
async def test_retention_accepts_the_three_choices(client, aluna, days):
    rid = await _create(client, aluna, retention_days=days)
    assert (await _get(client, aluna, rid))["retention_days"] == days


@pytest.mark.parametrize("days", [0, 1, 8, 31, 365, -7, "7", None, True])
async def test_retention_only_7_30_90(client, aluna, days):
    assert (await _post(client, aluna, retention_days=days)).status_code == 422
    assert await _count(Recording) == 0
    if days is not None:  # no PATCH, nulo é "não mudar"
        rid = await _create(client, aluna)
        assert (await _patch(client, aluna, rid, retention_days=days)).status_code == 422


async def test_open_recordings_cap_is_409(client, aluna):
    ids = [await _create(client, aluna) for _ in range(4)]
    # Duas ao mesmo tempo disputam a última vaga.
    pair = await asyncio.gather(_post(client, aluna), _post(client, aluna))
    assert sorted(r.status_code for r in pair) == [201, 409]
    bia = await _consented(client, "bia")
    await _create(client, bia)  # o teto é por usuário
    for rid, status in zip(ids, ("transcribing", "summarizing"), strict=False):
        await _exec(update(Recording).where(Recording.id == UUID(rid)).values(status=status))
        assert (await _post(client, aluna)).status_code == 409  # em andamento continua aberta
    for rid, status in zip(ids, ("ready", "failed"), strict=False):
        await _exec(update(Recording).where(Recording.id == UUID(rid)).values(status=status))
        await _create(client, aluna)
    assert (await _post(client, aluna)).status_code == 409
    assert (await _delete(client, aluna, ids[3])).status_code == 204
    await _create(client, aluna)


# --- listar e editar -----------------------------------------------------------------------


async def test_list_is_newest_first_paginated_and_only_mine(client, aluna):
    await _create(client, await _consented(client, "bia"))
    ids = [await _create(client, aluna) for _ in range(5)]
    start = datetime(2026, 1, 1, tzinfo=UTC)
    async with SessionLocal() as s:
        extra = [
            Recording(
                id=uuid4(),
                user_id=UUID(aluna["id"]),
                subject_id=UUID(aluna["subject_id"]),
                title=f"Antiga {n}",
                status="ready",
                consent_at=start,
                consent_version="2026-12",
                retention_days=30,
                language="pt",
                created_at=start - timedelta(days=n // 2),  # empates de data
            )
            for n in range(17)
        ]
        s.add_all(extra)
        await s.commit()
    first = (await client.get("/recordings", headers=auth(aluna))).json()
    assert [item["id"] for item in first["items"][:5]] == ids[::-1]
    assert len(first["items"]) == 20 and "notes" not in first["items"][0]
    second = (
        await client.get(
            "/recordings", params={"cursor": first["next_cursor"]}, headers=auth(aluna)
        )
    ).json()
    assert second["next_cursor"] is None
    seen = [item["id"] for item in first["items"] + second["items"]]
    assert len(seen) == 22 and set(seen) == set(ids) | {str(row.id) for row in extra}


async def test_patch_changes_title_and_retention_and_moves_the_deadline(client, aluna):
    rid = await _create(client, aluna)
    r = await _patch(client, aluna, rid, title="<b>Aula</b>", retention_days=7)
    assert r.status_code == 200, r.text
    assert (r.json()["title"], r.json()["retention_days"]) == ("<b>Aula</b>", 7)
    assert r.json()["delete_after"] is None  # o prazo só começa no envio
    assert (await _upload(client, aluna, rid)).status_code == 202
    week = (await _row(rid)).delete_after
    assert (await _patch(client, aluna, rid, retention_days=90)).status_code == 200
    row = await _row(rid)
    assert row.delete_after - week == timedelta(days=83)
    assert row.title == "<b>Aula</b>"
    r = await _patch(client, aluna, rid, title="Só o título")
    assert r.json()["retention_days"] == 90
    assert (await _row(rid)).delete_after == row.delete_after
    for bad in ({}, {"status": "ready"}, {"title": None}):
        assert (await _patch(client, aluna, rid, **bad)).status_code == 422


# --- notas ---------------------------------------------------------------------------------


async def test_notes_validate_count_length_and_order_and_are_plain_text(client, aluna):
    rid = await _create(client, aluna)
    good = [
        {"t_ms": 0, "text": "<script>alert(1)</script> **oi**"},
        {"t_ms": 1500, "text": " Fórmula: E = mc² 🎓\n"},
        {"t_ms": 1500, "text": "x" * 500},
    ]
    r = await _notes(client, aluna, rid, good)
    assert r.status_code == 200, r.text
    assert r.json()["notes"] == good == (await _get(client, aluna, rid))["notes"]

    bad = [
        [{"t_ms": n, "text": "a"} for n in range(201)],
        [{"t_ms": 0, "text": "x" * 501}],
        [{"t_ms": 2, "text": "a"}, {"t_ms": 1, "text": "b"}],
        [{"t_ms": -1, "text": "a"}],
        [{"t_ms": 120 * MINUTE + 1, "text": "a"}],
        [{"t_ms": True, "text": "a"}],
        [{"t_ms": 1.5, "text": "a"}],
        [{"t_ms": 0, "text": " \n"}],
        [{"t_ms": 0, "text": "a\x00"}],
        [{"t_ms": 0, "text": "a", "html": "b"}],
        [{"t_ms": 0}],
        None,
    ]
    for notes in bad:
        assert (await _notes(client, aluna, rid, notes)).status_code == 422, notes
    # Surrogate solto não passa pelo `json=` do httpx: vai como escape.
    r = await client.put(
        f"/recordings/{rid}/notes",
        content=b'{"notes": [{"t_ms": 0, "text": "a\\ud83d"}]}',
        headers=auth(aluna) | {"Content-Type": "application/json"},
    )
    assert r.status_code == 422
    assert (await _get(client, aluna, rid))["notes"] == good  # nada mudou

    full = [{"t_ms": n, "text": "a"} for n in range(200)]
    assert (await _notes(client, aluna, rid, full)).json()["notes"] == full
    assert (await _notes(client, aluna, rid, [])).json()["notes"] == []


async def test_notes_are_closed_after_the_upload(client, aluna):
    rid = await _create(client, aluna)
    notes = [{"t_ms": 5, "text": "Durante a aula"}]
    assert (await _notes(client, aluna, rid, notes)).status_code == 200
    assert (await _upload(client, aluna, rid)).status_code == 202
    assert (await _notes(client, aluna, rid, [])).status_code == 409
    assert (await _get(client, aluna, rid))["notes"] == notes


# --- áudio ---------------------------------------------------------------------------------


@pytest.mark.parametrize("kind", AUDIOS)
async def test_upload_accepts_each_supported_signature_and_rejects_others_415(client, aluna, kind):
    data, mime, ext = AUDIOS[kind]
    rid = await _create(client, aluna)
    # Imagem com `Content-Type` de áudio: vale a assinatura dos bytes, nunca o que o cliente diz.
    r = await _upload(client, aluna, rid, PNG, mime="audio/mp4")
    assert r.status_code == 415
    await _assert_nothing_stored(aluna, rid)

    r = await _upload(client, aluna, rid, data, mime="image/png")
    assert r.status_code == 202, r.text
    [file] = await _all(File)
    assert (file.mime, file.size_bytes) == (mime, len(data))
    assert file.storage_key.endswith(f".{ext}")
    assert await get_storage().get(file.storage_key) == data


HEIC = b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic" + b"\x00" * 32
NOT_AUDIO = {
    "vazio": b"",
    "png": PNG,
    "jpeg": im.make_jpeg(),
    "pdf": b"%PDF-1.7\n" + b"x" * 40,
    "webp": b"RIFF\x24\x00\x00\x00WEBPVP8 " + b"\x00" * 32,
    "heic": HEIC,
    "avif": HEIC.replace(b"heic", b"avif"),
    "html": b"<html><script>alert(1)</script></html>",
    "texto_id3": b"ID3 e uma marca de arquivos mp3",
    "utf16": "texto em utf-16 bem comprido".encode("utf-16"),
    "aac_adts": b"\xff\xf1\x50\x80" + b"\x00" * 40,
    "ff_repetido": b"\xff" * 64,
    "ftyp_fora_do_lugar": b"ftypM4A " + b"\x00" * 40,
    "zip": b"PK\x03\x04" + b"\x00" * 40,
}


@pytest.mark.parametrize("name", NOT_AUDIO)
def test_sniff_audio_rejects_everything_else(name):
    assert files_service.sniff_audio(NOT_AUDIO[name]) is None


@pytest.mark.parametrize("kind", AUDIOS)
def test_sniff_audio_survives_truncated_data(kind):
    data, mime, ext = AUDIOS[kind]
    assert files_service.sniff_audio(data) == (mime, ext)
    for size in range(12):  # curto demais para ter um cabeçalho: nunca `IndexError`
        assert files_service.sniff_audio(data[:size]) is None


async def test_empty_audio_is_400(client, aluna):
    rid = await _create(client, aluna)
    assert (await _upload(client, aluna, rid, b"")).status_code == 400
    await _assert_nothing_stored(aluna, rid)


async def test_over_40_mib_is_413_by_the_route_specific_limit_and_other_routes_keep_10_mib(
    client, aluna
):
    rid = await _create(client, aluna)
    big = M4A + bytes(40 * MIB + 1 - len(M4A))
    assert (await _upload(client, aluna, rid, big)).status_code == 413  # um byte acima
    assert (await _upload(client, aluna, rid, big + bytes(65 * 1024))).status_code == 413
    await _assert_nothing_stored(aluna, rid)
    # 11 MiB passam no áudio e só nele.
    eleven = big[: 11 * MIB]
    r = await client.post("/files", files={"file": ("a.m4a", eleven)}, headers=auth(aluna))
    assert r.status_code == 413
    r = await client.put(f"/recordings/{rid}/notes", content=eleven, headers=auth(aluna))
    assert r.status_code == 413
    assert (await _upload(client, aluna, rid, big[:-1])).status_code == 202  # exatos 40 MiB


@pytest.mark.parametrize("duration", [120 * MINUTE + 1, 10**12, 0, -1, "abc", "", 1.5])
async def test_duration_over_120_minutes_is_422(client, aluna, duration):
    rid = await _create(client, aluna)
    assert (await _upload(client, aluna, rid, duration_ms=duration)).status_code == 422
    await _assert_nothing_stored(aluna, rid)


async def test_missing_file_or_duration_is_422(client, aluna):
    rid = await _create(client, aluna)
    url = f"/recordings/{rid}/audio"
    r = await client.post(url, files={"file": ("a.m4a", M4A)}, headers=auth(aluna))
    assert r.status_code == 422
    r = await client.post(url, data={"duration_ms": "1000"}, headers=auth(aluna))
    assert r.status_code == 422
    await _assert_nothing_stored(aluna, rid)


async def test_upload_reserves_minutes_and_summary_tokens_and_enqueues_one_job(client, aluna):
    rid = await _create(client, aluna, retention_days=7)
    before = datetime.now(UTC)
    r = await _upload(client, aluna, rid, duration_ms=49 * MINUTE + 1)
    after = datetime.now(UTC)
    assert r.status_code == 202, r.text
    body = r.json()
    assert (body["status"], body["duration_ms"]) == ("queued", 49 * MINUTE + 1)
    deadline = datetime.fromisoformat(body["delete_after"]) - timedelta(days=7)
    assert before <= deadline <= after

    [usage] = await _all(AiUsage)
    assert (usage.kind, usage.status, usage.tier) == ("recording", "reserved", "capable")
    assert usage.est_minutes == 50  # arredonda para cima
    assert usage.est_tokens > 10_000
    assert (usage.ref_type, str(usage.ref_id)) == ("recording", rid)
    [job] = await _all(Job)
    assert (job.kind, job.status, job.payload) == (
        "ai.transcribe",
        "queued",
        {"recording_id": rid},
    )
    assert str(job.user_id) == aluna["id"]
    row = await _row(rid)
    [file] = await _all(File)
    assert (row.audio_file_id, row.usage_id) == (file.id, usage.id)
    meters = (await client.get("/ai/usage", headers=auth(aluna))).json()
    assert meters["monthly_recording_minutes"]["used"] == 50
    assert meters["monthly_tokens"]["used"] == usage.est_tokens


async def test_token_estimate_grows_with_duration_and_stays_bounded(client, aluna):
    await _uploaded(client, aluna, duration_ms=1)
    await _uploaded(client, aluna, duration_ms=120 * MINUTE)
    short, long = await _all(AiUsage)
    assert (short.est_minutes, long.est_minutes) == (1, 120)
    assert short.est_tokens < long.est_tokens < 100_000


async def test_upload_twice_is_409_and_does_not_double_charge(client, aluna):
    rid = await _create(client, aluna)
    pair = await asyncio.gather(_upload(client, aluna, rid), _upload(client, aluna, rid, OGG))
    assert sorted(r.status_code for r in pair) == [202, 409]
    assert (await _upload(client, aluna, rid)).status_code == 409
    for status in ("transcribing", "summarizing", "ready", "failed"):
        reset_all()
        await _exec(update(Recording).values(status=status))
        assert (await _upload(client, aluna, rid)).status_code == 409
    assert await _count(AiUsage) == await _count(Job) == await _count(File) == 1
    assert len(_stored(aluna)) == 1


@pytest.mark.parametrize(
    ("setting", "value", "which"),
    [
        ("ai_monthly_recording_minutes", 49, "monthly_recording_minutes"),
        ("ai_monthly_tokens", 100, "monthly_tokens"),
    ],
)
async def test_quota_exceeded_is_429_and_stores_nothing(
    client, aluna, monkeypatch, setting, value, which
):
    rid = await _create(client, aluna)
    monkeypatch.setattr(get_settings(), setting, value)
    r = await _upload(client, aluna, rid)
    assert r.status_code == 429
    assert (r.json()["detail"]["code"], r.json()["detail"]["which"]) == ("quota_exceeded", which)
    assert int(r.headers["Retry-After"]) >= 1
    assert await _count(AiUsage) == 0
    await _assert_nothing_stored(aluna, rid)
    monkeypatch.undo()
    assert (await _upload(client, aluna, rid)).status_code == 202  # dá para tentar de novo


async def test_queued_jobs_cap_is_409_and_stores_nothing(client, aluna, monkeypatch):
    monkeypatch.setattr(get_settings(), "ai_max_queued_jobs_per_user", 1)
    await _uploaded(client, aluna)
    rid = await _create(client, aluna)
    assert (await _upload(client, aluna, rid)).status_code == 409
    assert len(_stored(aluna)) == 1
    assert (await _row(rid)).status == "created"


@pytest.mark.parametrize("error", [RuntimeError, asyncio.CancelledError])
async def test_rollback_after_the_storage_write_deletes_the_bytes(
    client, aluna, monkeypatch, error
):
    rid = await _create(client, aluna)
    written = []

    async def boom(*args, **kwargs):
        written.extend(_stored(aluna))
        raise error

    monkeypatch.setattr(quota, "reserve", boom)
    with pytest.raises(error):
        await _upload(client, aluna, rid)
    assert len(written) == 1  # os bytes já estavam lá
    await _assert_nothing_stored(aluna, rid)


async def test_failed_storage_write_leaves_no_partial_bytes(client, aluna, monkeypatch):
    rid = await _create(client, aluna)
    real = type(get_storage()).put

    async def partial(self, key, data):
        await real(self, key, data[:10])
        raise OSError("disco cheio")

    monkeypatch.setattr(type(get_storage()), "put", partial)
    with pytest.raises(OSError):
        await _upload(client, aluna, rid)
    await _assert_nothing_stored(aluna, rid)


async def test_upload_is_rate_limited(client, aluna):
    rid = await _create(client, aluna)
    statuses = [(await _upload(client, aluna, rid, PNG)).status_code for _ in range(6)]
    assert statuses == [415] * 5 + [429]


async def test_audio_is_owner_only_and_not_in_read_grants(client, fake_transcriber):
    ana = await _consented(client, "ana", visibility="public")
    bia = await _consented(client, "bia", visibility="public")
    community = {"name": "Turma", "category": "enem", "visibility": "public"}
    r = await client.post(
        "/communities", json=community | {"join_policy": "open"}, headers=auth(ana)
    )
    assert r.status_code in (200, 201), r.text
    r = await client.post(f"/communities/{r.json()['id']}/join", headers=auth(bia))
    assert r.status_code == 200, r.text

    # Controle: bia lê o anexo de um post da ana.
    r = await client.post("/files", files={"file": ("a.png", PNG)}, headers=auth(ana))
    picture = r.json()["id"]
    post = {"kind": "text", "body": "foto", "visibility": "public"}
    r = await client.post(
        "/posts", json=post | {"attachment_file_ids": [picture]}, headers=auth(ana)
    )
    assert r.status_code == 201, r.text
    assert (await client.get(f"/files/{picture}/link", headers=auth(bia))).status_code == 200

    audio = (await _row(await _uploaded(client, ana))).audio_file_id
    denied = await client.get(f"/files/{audio}/link", headers=auth(bia))
    missing = await client.get(f"/files/{uuid4()}/link", headers=auth(bia))
    assert denied.status_code == missing.status_code == 404
    assert denied.json() == missing.json()

    link = (await client.get(f"/files/{audio}/link", headers=auth(ana))).json()
    r = await client.get(link["path"])
    assert (r.content, r.headers["Content-Type"]) == (M4A, "audio/mp4")


async def test_audio_file_is_locked_and_in_use(client, aluna):
    rid = await _create(client, aluna)
    statements = []

    def spy(conn, cursor, statement, *args):
        statements.append(" ".join(statement.split()))

    event.listen(engine.sync_engine, "before_cursor_execute", spy)
    try:
        assert (await _upload(client, aluna, rid)).status_code == 202
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", spy)

    def position(*parts) -> int:
        return next(i for i, sql in enumerate(statements) if all(p in sql for p in parts))

    locked = position("FROM files", "FOR UPDATE")
    checked = position("FROM files", "recordings.audio_file_id = files.id")
    bound = position("UPDATE recordings", "audio_file_id=")
    assert position("INSERT INTO files") < locked < checked < bound

    audio = str((await _row(rid)).audio_file_id)
    r = await client.delete(f"/files/{audio}", headers=auth(aluna))
    assert r.status_code == 409
    assert len(_stored(aluna)) == 1
    # Em uso também para qualquer segundo uso do mesmo arquivo.
    async with SessionLocal() as s:
        used = select(File.id).where(files_service.in_use())
        assert str(await s.scalar(used)) == audio
    post = {"kind": "text", "body": "x", "visibility": "private", "attachment_file_ids": [audio]}
    r = await client.post("/posts", json=post, headers=auth(aluna))
    assert 400 <= r.status_code < 500


# --- apagar --------------------------------------------------------------------------------


async def test_delete_before_upload_removes_row(client, aluna):
    rid = await _create(client, aluna)
    assert (await _delete(client, aluna, rid)).status_code == 204
    assert await _count(Recording) == 0
    assert (await _delete(client, aluna, rid)).status_code == 404
    assert (await _upload(client, aluna, rid)).status_code == 404
    assert _stored(aluna) == []


async def test_delete_queued_removes_audio_cancels_the_job_and_returns_the_quota(client, aluna):
    kept = await _uploaded(client, aluna)
    rid = await _uploaded(client, aluna)
    assert (await _delete(client, aluna, rid)).status_code == 204
    assert [str(row.id) for row in await _all(Recording)] == [kept]
    assert await _count(File) == len(_stored(aluna)) == 1
    assert {job.payload["recording_id"]: job.status for job in await _all(Job)} == {
        kept: "queued",
        rid: "cancelled",
    }
    first, second = await _all(AiUsage)
    assert (first.status, str(first.ref_id)) == ("reserved", kept)
    assert (second.status, second.ref_id) == ("released", None)
    assert (await _row(kept)).audio_file_id is not None


async def test_delete_while_a_job_runs_leaves_the_charge_for_the_job(client, aluna):
    rid = await _uploaded(client, aluna)
    await _exec(
        update(Recording).values(status="transcribing"), update(Job).values(status="running")
    )
    assert (await _delete(client, aluna, rid)).status_code == 204
    assert await _count(Recording) == await _count(File) == 0 and _stored(aluna) == []
    [usage], [job] = await _all(AiUsage), await _all(Job)
    assert (usage.status, usage.ref_id, job.status) == ("reserved", None, "running")


async def test_delete_after_the_transcription_keeps_the_minutes_already_spent(client, aluna):
    rid = await _uploaded(client, aluna)
    async with SessionLocal() as s:
        [usage] = await s.scalars(select(AiUsage))
        await quota.settle(
            s,
            quota.Reservation(usage.id, usage.kind, usage.tier),
            model="faster-whisper",
            input_tokens=0,
            output_tokens=0,
            minutes=42,
            final=False,
        )
        s.add(RecordingSegment(recording_id=UUID(rid), idx=0, start_ms=0, end_ms=9, text="Oi"))
        await s.execute(update(Recording).values(status="summarizing"))
        await s.commit()
    assert (await _delete(client, aluna, rid)).status_code == 204
    [usage] = await _all(AiUsage)
    assert (usage.status, usage.minutes, usage.model) == ("settled", 42, "faster-whisper")
    async with SessionLocal() as s:
        assert await s.scalar(select(func.count()).select_from(RecordingSegment)) == 0


async def test_delete_ready_keeps_the_settled_usage(client, aluna):
    rid = await _uploaded(client, aluna)
    await _exec(
        update(Recording).values(status="ready"),
        update(Job).values(status="done"),
        update(AiUsage).values(status="settled", minutes=50, input_tokens=9),
    )
    assert (await _delete(client, aluna, rid)).status_code == 204
    [usage] = await _all(AiUsage)
    assert (usage.status, usage.minutes, usage.input_tokens) == ("settled", 50, 9)
    assert usage.ref_id is None and _stored(aluna) == []


async def test_delete_survives_a_storage_failure(client, aluna, monkeypatch):
    rid = await _uploaded(client, aluna)

    async def fail(self, key):
        raise OSError("disco indisponível")

    monkeypatch.setattr(type(get_storage()), "delete", fail)
    assert (await _delete(client, aluna, rid)).status_code == 204
    assert await _count(Recording) == await _count(File) == 0


# --- isolamento ----------------------------------------------------------------------------


async def test_other_users_recording_is_404_on_every_route(client, aluna):
    rid = await _create(client, aluna)
    bia = await _consented(client, "bia")

    async def attempts(target) -> list:
        reset_all()
        return [
            await client.get(f"/recordings/{target}", headers=auth(bia)),
            await _patch(client, bia, target, title="Minha", retention_days=7),
            await _notes(client, bia, target, [{"t_ms": 0, "text": "x"}]),
            await _upload(client, bia, target),
            await _delete(client, bia, target),
        ]

    before = await _get(client, aluna, rid)
    for r, missing in zip(await attempts(rid), await attempts(uuid4()), strict=True):
        assert r.status_code == missing.status_code == 404
        assert r.json() == missing.json() == {"detail": "Gravação não encontrada"}
    assert await _get(client, aluna, rid) == before
    assert _stored(bia) == [] and await _count(AiUsage) == 0
    listed = await client.get("/recordings", headers=auth(bia))
    assert listed.json() == {"items": [], "next_cursor": None}
