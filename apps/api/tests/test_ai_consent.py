"""Consentimento de IA: aceite, revogacao, regra de idade e a trava `ConsentedUser`."""

import re
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import APIRouter
from sqlalchemy import func, select

from estudos.core.db import SessionLocal
from estudos.modules.ai import consent as consent_module
from estudos.modules.ai.consent import (
    CONSENT_TEXT_PT,
    CONSENT_VERSION,
    ConsentedUser,
    require_consent,
)
from estudos.modules.ai.models import AiConsent
from estudos.modules.ai.policy import can_record_lesson, can_use_history
from estudos.modules.ai.recordings_router import router as recordings_router
from estudos.modules.ai.router import router as ai_router
from estudos.modules.users import clock
from estudos.modules.users.models import User
from tests.ai_routes import AI_ROUTES
from tests.conftest import auth

ADULT = "2000-01-01"
MINOR = "2015-01-01"
NOW = datetime(2026, 12, 24, 15, 0, tzinfo=UTC)


@pytest.fixture(autouse=True)
def at(monkeypatch):
    """Relogio parado em `NOW`; `at(momento)` o move."""

    def move(moment: datetime) -> None:
        monkeypatch.setattr(clock, "utcnow", lambda: moment)

    move(NOW)
    return move


async def _birth(client, tokens, birth_date) -> None:
    r = await client.patch("/me", json={"birth_date": birth_date}, headers=auth(tokens))
    assert r.status_code == 200, r.text


async def _row(tokens_user_email: str = "ana@example.com") -> AiConsent | None:
    async with SessionLocal() as s:
        uid = await s.scalar(select(User.id).where(User.email == tokens_user_email))
        return await s.get(AiConsent, uid)


async def _count() -> int:
    async with SessionLocal() as s:
        return await s.scalar(select(func.count()).select_from(AiConsent))


async def _put(client, tokens, **body):
    return await client.put("/ai/consent", json={"accept": True, **body}, headers=auth(tokens))


# --- a trava ConsentedUser -----------------------------------------------------------------


@pytest.fixture
def probe(app):
    """Rota so de teste com `ConsentedUser`, montada NESTE `app` (cada teste tem o seu).

    Ainda nao existe rota de IA que exija consentimento (chegam nas proximas tarefas), entao a
    trava e provada pela propria dependencia. Fora de `/ai/`, para nao entrar na matriz.
    """
    router = APIRouter()

    @router.get("/_consent-probe")
    async def _probe(user: ConsentedUser):
        return {"user_id": str(user.id)}

    app.include_router(router)
    return "/_consent-probe"


async def test_routes_require_consent_and_answer_403_code(client, ana, probe):
    r = await client.get(probe, headers=auth(ana))
    assert (r.status_code, r.json()) == (403, {"detail": {"code": "consent_required"}})
    assert await _count() == 0  # a trava nao grava nada

    assert (await _put(client, ana)).status_code == 200
    assert (await client.get(probe, headers=auth(ana))).status_code == 200

    assert (await client.delete("/ai/consent", headers=auth(ana))).status_code == 204
    r = await client.get(probe, headers=auth(ana))
    assert (r.status_code, r.json()) == (403, {"detail": {"code": "consent_required"}})


async def test_consent_gate_still_needs_authentication(client, probe):
    assert (await client.get(probe)).status_code == 401


async def test_consent_gate_writes_nothing(client, ana, probe):
    await _put(client, ana)
    async with SessionLocal() as s:
        before = (await s.scalar(select(AiConsent))).__dict__.copy()
    assert (await client.get(probe, headers=auth(ana))).status_code == 200
    async with SessionLocal() as s:
        after = (await s.scalar(select(AiConsent))).__dict__.copy()
    before.pop("_sa_instance_state")
    after.pop("_sa_instance_state")
    assert before == after


def _dependency_calls(dependant) -> set:
    calls = {dependant.call}
    for sub in dependant.dependencies:
        calls |= _dependency_calls(sub)
    return calls


def test_consent_gate_is_exactly_on_the_routes_that_need_it():
    """A matriz `AI_ROUTES` diz quais exigem consentimento; o app tem de concordar."""
    needs = {(r.method, r.path): r.needs_consent for r in AI_ROUTES}
    seen = 0
    # O `app` aninha os routers; os roteadores de IA sao os mesmos.
    for route in [*ai_router.routes, *recordings_router.routes]:
        path = route.path
        for method in route.methods - {"HEAD"}:
            gated = require_consent in _dependency_calls(route.dependant)
            assert gated == needs[(method, path)], f"{method} {path}"
            seen += 1
    assert seen == len(AI_ROUTES)


# --- aceite --------------------------------------------------------------------------------


async def test_get_without_row_is_not_accepted_and_creates_nothing(client, ana):
    r = await client.get("/ai/consent", headers=auth(ana))
    assert r.status_code == 200
    body = r.json()
    assert body == {
        "accepted": False,
        "terms_version": None,
        "accepted_at": None,
        "revoked_at": None,
        "use_history": False,
        "can_use_history": False,  # sem data de nascimento: menor restrito
        "text_version": CONSENT_VERSION,
        "text": CONSENT_TEXT_PT,
    }
    assert await _count() == 0


async def test_put_consent_is_idempotent_and_records_version_and_time(client, ana, at):
    r = await _put(client, ana)
    assert r.status_code == 200, r.text
    assert r.json()["accepted"] is True
    assert r.json()["terms_version"] == CONSENT_VERSION == "2026-12-26"
    assert r.json()["accepted_at"] == "2026-12-24T15:00:00Z"
    assert r.json()["use_history"] is False

    at(NOW + timedelta(days=3))
    again = await _put(client, ana)
    assert again.status_code == 200
    assert again.json() == r.json()  # mesmo aceite: o horario nao anda
    assert await _count() == 1

    row = await _row()
    assert (row.terms_version, row.accepted_at, row.revoked_at) == (CONSENT_VERSION, NOW, None)


async def test_put_consent_with_outdated_terms_version_records_the_new_acceptance(client, ana, at):
    await _put(client, ana)
    async with SessionLocal() as s:
        row = await s.scalar(select(AiConsent))
        row.terms_version = "2020-01"
        await s.commit()
    at(NOW + timedelta(days=1))
    r = await _put(client, ana)
    assert (r.json()["terms_version"], r.json()["accepted_at"]) == (
        CONSENT_VERSION,
        "2026-12-25T15:00:00Z",
    )
    assert await _count() == 1


async def _set_version(version: str) -> None:
    async with SessionLocal() as s:
        row = await s.scalar(select(AiConsent))
        row.terms_version = version
        await s.commit()


async def test_acceptance_of_an_older_text_does_not_count(client, ana, probe):
    """O texto mudou: quem aceitou o antigo precisa ler e aceitar o novo."""
    await _birth(client, ana, ADULT)
    await _put(client, ana, use_history=True)
    await _set_version("2026-12")

    r = await client.get(probe, headers=auth(ana))
    assert (r.status_code, r.json()) == (403, {"detail": {"code": "consent_required"}})
    got = (await client.get("/ai/consent", headers=auth(ana))).json()
    assert (got["accepted"], got["use_history"], got["revoked_at"]) == (False, False, None)
    assert (got["terms_version"], got["text_version"]) == ("2026-12", CONSENT_VERSION)
    async with SessionLocal() as s:
        user = await s.scalar(select(User))
        row = await s.get(AiConsent, user.id)
        assert consent_module.effective_use_history(user, row) is False

    assert (await _put(client, ana)).json()["accepted"] is True
    assert (await client.get(probe, headers=auth(ana))).status_code == 200


# --- so o historico (PATCH) ----------------------------------------------------------------


async def _patch(client, tokens, **body):
    return await client.patch("/ai/consent", json=body, headers=auth(tokens))


async def test_patch_changes_only_the_history_of_an_active_consent(client, ana, at):
    await _birth(client, ana, ADULT)
    accepted = (await _put(client, ana)).json()
    at(NOW + timedelta(hours=2))
    on = await _patch(client, ana, use_history=True)
    assert (on.status_code, on.json()) == (200, accepted | {"use_history": True})
    off = await _patch(client, ana, use_history=False)
    assert (off.status_code, off.json()) == (200, accepted)


@pytest.mark.parametrize("state", ["nunca", "revogado", "versao_antiga"])
async def test_patch_never_reactivates_a_consent(client, ana, state):
    """Uma tela desatualizada nao pode desfazer a revogacao feita em outro aparelho."""
    await _birth(client, ana, ADULT)
    if state != "nunca":
        await _put(client, ana)
    if state == "revogado":
        await client.delete("/ai/consent", headers=auth(ana))
    if state == "versao_antiga":
        await _set_version("2026-12")
    before = (await client.get("/ai/consent", headers=auth(ana))).json()
    for value in (True, False):
        r = await _patch(client, ana, use_history=value)
        assert (r.status_code, r.json()) == (403, {"detail": {"code": "consent_required"}})
    assert (await client.get("/ai/consent", headers=auth(ana))).json() == before
    assert before["accepted"] is False


async def test_patch_history_is_denied_to_a_minor(client, ana):
    await _birth(client, ana, MINOR)
    await _put(client, ana)
    r = await _patch(client, ana, use_history=True)
    assert (r.status_code, r.json()) == (403, {"detail": {"code": "history_not_allowed"}})
    assert (await _patch(client, ana, use_history=False)).status_code == 200


async def test_patch_body_is_only_use_history(client, ana):
    await _put(client, ana)
    for body in ({}, {"use_history": None}, {"use_history": False, "accept": True}):
        assert (await _patch(client, ana, **body)).status_code == 422, body


async def test_put_accept_false_or_missing_is_422(client, ana):
    for body in ({"accept": False}, {}, {"accept": "talvez"}, {"accept": True, "x": 1}):
        r = await client.put("/ai/consent", json=body, headers=auth(ana))
        assert r.status_code == 422, body
    assert await _count() == 0


async def test_put_updates_use_history_for_an_adult(client, ana):
    await _birth(client, ana, ADULT)
    assert (await _put(client, ana, use_history=True)).json()["use_history"] is True
    got = (await client.get("/ai/consent", headers=auth(ana))).json()
    assert (got["use_history"], got["can_use_history"]) == (True, True)
    # Reenviar sem o campo volta ao padrao (`false`): o PUT descreve o estado inteiro.
    assert (await _put(client, ana)).json()["use_history"] is False
    assert (await _row()).use_history is False


async def test_revoke_blocks_new_calls_but_keeps_content(client, ana, probe):
    await _birth(client, ana, ADULT)
    await _put(client, ana, use_history=True)
    r = await client.delete("/ai/consent", headers=auth(ana))
    assert r.status_code == 204
    assert (await client.get(probe, headers=auth(ana))).status_code == 403

    got = (await client.get("/ai/consent", headers=auth(ana))).json()
    assert (got["accepted"], got["use_history"]) == (False, False)
    assert got["revoked_at"] == "2026-12-24T15:00:00Z"
    assert got["terms_version"] == CONSENT_VERSION  # a linha continua: nada e apagado
    row = await _row()
    assert (row.revoked_at, row.use_history) == (NOW, False)


async def test_revoke_is_idempotent_and_does_not_move_revoked_at(client, ana, at):
    await _put(client, ana)
    await client.delete("/ai/consent", headers=auth(ana))
    at(NOW + timedelta(hours=5))
    assert (await client.delete("/ai/consent", headers=auth(ana))).status_code == 204
    assert (await _row()).revoked_at == NOW


async def test_revoke_without_row_is_a_noop(client, ana):
    assert (await client.delete("/ai/consent", headers=auth(ana))).status_code == 204
    assert await _count() == 0


async def test_re_accept_after_revoke_clears_revoked_at_and_resets_accepted_at(
    client, ana, at, probe
):
    await _put(client, ana)
    await client.delete("/ai/consent", headers=auth(ana))
    at(NOW + timedelta(days=2))
    r = await _put(client, ana)
    assert r.status_code == 200
    assert (r.json()["accepted"], r.json()["revoked_at"]) == (True, None)
    assert r.json()["accepted_at"] == "2026-12-26T15:00:00Z"
    assert (await client.get(probe, headers=auth(ana))).status_code == 200
    assert await _count() == 1


# --- regra de idade ------------------------------------------------------------------------


@pytest.mark.parametrize("birth", [MINOR, None], ids=["menor", "sem_data"])
async def test_minor_cannot_enable_history(client, ana, birth):
    if birth:
        await _birth(client, ana, birth)
    r = await _put(client, ana, use_history=True)
    assert (r.status_code, r.json()) == (403, {"detail": {"code": "history_not_allowed"}})
    assert await _count() == 0  # nada gravado, nem o aceite

    # Sem o historico o menor aceita e usa a IA normalmente (ADR 0005).
    ok = await _put(client, ana, use_history=False)
    assert ok.status_code == 200
    assert (ok.json()["use_history"], ok.json()["can_use_history"]) == (False, False)


async def test_adult_can_enable_history(client, ana):
    await _birth(client, ana, ADULT)
    r = await _put(client, ana, use_history=True)
    assert r.status_code == 200
    assert (r.json()["use_history"], r.json()["can_use_history"]) == (True, True)


async def test_denied_history_leaves_an_existing_consent_untouched(client, ana):
    await _put(client, ana)
    r = await _put(client, ana, use_history=True)
    assert r.status_code == 403
    row = await _row()
    assert (row.accepted_at, row.use_history) == (NOW, False)


async def test_user_turning_minor_forces_history_off_on_next_use(client, ana):
    await _birth(client, ana, ADULT)
    await _put(client, ana, use_history=True)
    assert (await _row()).use_history is True

    await _birth(client, ana, MINOR)  # a data muda depois do aceite
    got = (await client.get("/ai/consent", headers=auth(ana))).json()
    assert (got["accepted"], got["use_history"], got["can_use_history"]) == (True, False, False)
    # O mesmo GET corrige a linha gravada (unico lugar deterministico: `consent.load`).
    assert (await _row()).use_history is False

    await _birth(client, ana, ADULT)  # voltar a adulto nao religa sozinho
    got = (await client.get("/ai/consent", headers=auth(ana))).json()
    assert (got["use_history"], got["can_use_history"]) == (False, True)


async def test_effective_use_history_ignores_a_stale_stored_flag(client, ana):
    """Consumidores (ContextBuilder) usam o helper: linha antiga `true` + menor => `false`."""
    await _birth(client, ana, ADULT)
    await _put(client, ana, use_history=True)
    async with SessionLocal() as s:
        user = await s.scalar(select(User))
        row = await s.get(AiConsent, user.id)
        assert consent_module.effective_use_history(user, row) is True
        user.birth_date = datetime(2015, 1, 1).date()
        assert row.use_history is True  # ninguem corrigiu ainda
        assert consent_module.effective_use_history(user, row) is False
        row.revoked_at = NOW
        user.birth_date = datetime(2000, 1, 1).date()
        assert consent_module.effective_use_history(user, row) is False
        assert consent_module.effective_use_history(user, None) is False


# --- politica ------------------------------------------------------------------------------


def test_policy_functions():
    adult = User(email="a@x", password_hash="x", birth_date=datetime(2000, 1, 1).date())
    minor = User(email="b@x", password_hash="x", birth_date=datetime(2015, 1, 1).date())
    nobody = User(email="c@x", password_hash="x", birth_date=None)
    assert [can_use_history(u) for u in (adult, minor, nobody)] == [True, False, False]
    assert [can_record_lesson(u) for u in (adult, minor, nobody)] == [True, True, True]


# --- isolamento, limites e texto -----------------------------------------------------------


async def test_consent_is_per_user(client, ana, bia, probe):
    await _put(client, ana)
    assert (await client.get(probe, headers=auth(bia))).status_code == 403
    got = (await client.get("/ai/consent", headers=auth(bia))).json()
    assert got["accepted"] is False
    await client.delete("/ai/consent", headers=auth(bia))
    assert (await client.get(probe, headers=auth(ana))).status_code == 200
    assert await _count() == 1


async def test_exempt_routes_work_without_consent(client, ana):
    for method, path, body in (
        ("GET", "/ai/consent", None),
        ("GET", "/ai/usage", None),
        ("GET", "/ai/preferences", None),
        ("PUT", "/ai/preferences", {"styles": ["concise"]}),
        ("DELETE", "/ai/preferences", None),
        ("DELETE", "/ai/consent", None),
    ):
        r = await client.request(method, path, json=body, headers=auth(ana))
        assert r.status_code in (200, 204), (method, path, r.text)


async def test_consent_writes_are_rate_limited(client, ana):
    statuses = [(await _put(client, ana)).status_code for _ in range(21)]
    assert statuses == [200] * 20 + [429]


def test_consent_text_states_what_the_code_does():
    text = CONSENT_TEXT_PT
    assert "Anthropic" in text
    assert "provedor externo" in text
    assert "áudio" in text and "transcrito" in text and "servidor do app" in text
    assert "Revogar" in text and "não apaga" in text
    assert "Apagar seus dados de IA é uma ação separada" in text
    assert "histórico" in text and "18 anos" in text


def test_consent_text_admits_third_party_content_the_student_sends():
    """ "Perguntar ao Tutor" num post da Rede e post salvo levam texto de outra pessoa."""
    assert "não acrescenta por conta própria" in CONSENT_TEXT_PT
    assert "O app não envia" not in CONSENT_TEXT_PT
    [line] = [li for li in CONSENT_TEXT_PT.splitlines() if "questão da Rede" in li]
    for part in ("post salvo", "texto colado", "provedor", "outras pessoas"):
        assert part in line


def test_consent_text_has_no_unaccented_portuguese_words():
    # Texto mostrado ao aluno (inclusive adolescente): "e enviado" sem acento muda o sentido.
    assert not re.search(r"\b(voce|nao|historico|audio|sao|so|acao|ja)\b", CONSENT_TEXT_PT)
    assert not re.search(r"\be (enviado|transcrito|opcional|uma)\b", CONSENT_TEXT_PT)


async def test_get_returns_the_text_the_user_accepts(client, ana):
    got = (await client.get("/ai/consent", headers=auth(ana))).json()
    assert got["text"] == CONSENT_TEXT_PT
    assert got["text_version"] == CONSENT_VERSION
