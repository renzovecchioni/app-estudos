"""Preferencias de aprendizado declaradas pelo usuario (`/ai/preferences`)."""

import pytest
from sqlalchemy import func, select

from estudos.core.db import SessionLocal
from estudos.modules.ai.models import AiPreference
from tests.conftest import auth

STYLES = ["concise", "deep", "proofs", "examples", "visual", "commented"]
DEFAULT = {"styles": [], "education_level": None, "notes": None}


async def _count() -> int:
    async with SessionLocal() as s:
        return await s.scalar(select(func.count()).select_from(AiPreference))


async def _put(client, tokens, **body):
    return await client.put("/ai/preferences", json=body, headers=auth(tokens))


async def _get(client, tokens):
    r = await client.get("/ai/preferences", headers=auth(tokens))
    assert r.status_code == 200, r.text
    return r.json()


async def test_get_works_without_consent_and_returns_defaults_without_creating_a_row(client, ana):
    assert await _get(client, ana) == DEFAULT
    assert await _count() == 0


async def test_put_upserts_and_get_returns_it_without_consent(client, ana):
    r = await _put(client, ana, styles=["concise", "examples"], education_level="medio", notes="oi")
    assert r.status_code == 200, r.text
    expected = {"styles": ["concise", "examples"], "education_level": "medio", "notes": "oi"}
    assert r.json() == expected
    assert await _get(client, ana) == expected

    again = await _put(client, ana, styles=["visual"])  # PUT substitui tudo
    assert again.json() == {"styles": ["visual"], "education_level": None, "notes": None}
    assert await _count() == 1


async def test_put_validates_styles_level_and_notes_length(client, ana):
    bad = [
        {"styles": ["concise"], "education_level": "doutorado"},
        {"education_level": ""},
        {"notes": "x" * 301},
        {"styles": "concise"},
        {"styles": [1]},
        {"notes": 5},
        {"extra": 1},
    ]
    for body in bad:
        assert (await _put(client, ana, **body)).status_code == 422, body
    assert await _count() == 0


async def test_limits_boundaries_are_accepted(client, ana):
    for level in ("fundamental", "medio", "superior", None):
        r = await _put(client, ana, education_level=level)
        assert r.status_code == 200 and r.json()["education_level"] == level
    r = await _put(client, ana, styles=STYLES, notes="x" * 300)
    assert r.status_code == 200
    assert r.json()["styles"] == STYLES
    assert len(r.json()["notes"]) == 300
    assert (await _put(client, ana, styles=[])).status_code == 200


async def test_notes_length_counts_after_trimming(client, ana):
    r = await _put(client, ana, notes="  " + "x" * 300 + "  \n")
    assert r.status_code == 200
    assert r.json()["notes"] == "x" * 300
    r = await _put(client, ana, notes="   ")
    assert r.json()["notes"] is None  # so espacos = sem anotacao


async def test_duplicate_styles_rejected_and_unknown_style_rejected(client, ana):
    assert (await _put(client, ana, styles=["deep", "deep"])).status_code == 422
    assert (await _put(client, ana, styles=["deep", "poetic"])).status_code == 422
    assert (await _put(client, ana, styles=STYLES + ["concise"])).status_code == 422
    assert (await _put(client, ana, styles=["DEEP"])).status_code == 422
    assert await _count() == 0


async def test_delete_resets_to_default(client, ana):
    await _put(client, ana, styles=["deep"], education_level="superior", notes="nota")
    r = await client.delete("/ai/preferences", headers=auth(ana))
    assert r.status_code == 204
    assert await _get(client, ana) == DEFAULT
    assert await _count() == 0
    # Idempotente: sem linha tambem e 204.
    assert (await client.delete("/ai/preferences", headers=auth(ana))).status_code == 204


async def test_get_works_without_consent(client, ana):
    consent = await client.get("/ai/consent", headers=auth(ana))
    assert consent.json()["accepted"] is False
    assert await _get(client, ana) == DEFAULT


async def test_notes_are_plain_text_roundtrip(client, ana):
    notes = "<script>alert(1)</script> **negrito** [link](http://x.y) &amp;\nsegunda linha"
    r = await _put(client, ana, notes=notes)
    assert r.status_code == 200
    assert r.json()["notes"] == notes
    assert (await _get(client, ana))["notes"] == notes
    async with SessionLocal() as s:
        assert (await s.scalar(select(AiPreference))).notes == notes


@pytest.mark.parametrize("bad", ["a\x00b", "a\x1b[31mb", "a\x07b"])
async def test_notes_with_nul_or_control_characters_are_422(client, ana, bad):
    assert (await _put(client, ana, notes=bad)).status_code == 422


async def test_preferences_are_per_user(client, ana, bia):
    await _put(client, ana, styles=["deep"], notes="so da ana")
    assert await _get(client, bia) == DEFAULT
    await client.delete("/ai/preferences", headers=auth(bia))
    assert (await _get(client, ana))["notes"] == "so da ana"
    await _put(client, bia, styles=["visual"])
    assert (await _get(client, ana))["styles"] == ["deep"]
    assert await _count() == 2


async def test_preferences_writes_are_rate_limited(client, ana):
    statuses = [(await _put(client, ana)).status_code for _ in range(31)]
    assert statuses == [200] * 30 + [429]
