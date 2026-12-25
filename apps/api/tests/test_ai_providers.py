"""Camada de provedores de IA. A rede e sempre simulada (`MockTransport`): nada sai da maquina."""

import asyncio
import base64
import json
import logging
import traceback
from typing import Annotated

import anthropic
import httpx2
import pytest
from fastapi import Depends, FastAPI
from httpx import ASGITransport, AsyncClient

from estudos.core.config import Settings, get_settings
from estudos.modules.ai.deps import LLMDep, TranscriberDep, get_llm, provider_errors_to_http
from estudos.modules.ai.providers import anthropic as adapter
from estudos.modules.ai.providers import registry
from estudos.modules.ai.providers.anthropic import AnthropicProvider
from estudos.modules.ai.providers.base import (
    LLMBlock,
    LLMMessage,
    LLMRequest,
    LLMResult,
    ProviderError,
    ProviderRefused,
    ProviderTimeout,
    ProviderUnavailable,
    ProviderUsage,
    TranscriptResult,
    output_budget,
)
from estudos.modules.ai.providers.echo import TEST_PREFIX, EchoProvider, EchoTranscriber
from estudos.modules.ai.tiers import TASK_TIERS, tier_for
from tests.ai_fakes import FakeLLM, FakeTranscriber, serialize

KEY = "sk-ant-test-0000"
VENDOR_TEXT = "texto-cru-do-fornecedor"


@pytest.fixture(autouse=True)
def _fresh_registry():
    registry.reset_providers()
    yield
    registry.reset_providers()


@pytest.fixture(autouse=True)
def waits(monkeypatch) -> list[float]:
    """Troca a espera entre tentativas: registra o tempo pedido e nao dorme."""
    seen: list[float] = []

    async def fake_wait(seconds: float) -> None:
        seen.append(seconds)

    monkeypatch.setattr(adapter, "_wait", fake_wait)
    return seen


def make_settings(**overrides) -> Settings:
    values = {
        "jwt_secret": "x" * 32,
        "ai_provider": "anthropic",
        "anthropic_api_key": KEY,
        "ai_model_cheap": "modelo-barato",
        "ai_model_capable": "modelo-capaz",
    }
    return Settings(_env_file=None, **(values | overrides))


def make_provider(handler, **overrides) -> AnthropicProvider:
    client = httpx2.AsyncClient(transport=httpx2.MockTransport(handler))
    return AnthropicProvider(make_settings(**overrides), http_client=client)


def make_request(**overrides) -> LLMRequest:
    values = {
        "task": "tutor",
        "tier": "capable",
        "system": "Voce e um tutor.",
        "messages": [LLMMessage("user", [LLMBlock("text", text="Oi")])],
        "max_tokens": 100,
    }
    return LLMRequest(**(values | overrides))


def ok(request: httpx2.Request, **overrides) -> httpx2.Response:
    body = {
        "id": "msg_1",
        "type": "message",
        "role": "assistant",
        "model": json.loads(request.content)["model"],
        "content": [{"type": "text", "text": "Ola"}],
        "stop_reason": "end_turn",
        "stop_sequence": None,
        "usage": {"input_tokens": 11, "output_tokens": 7},
    }
    return httpx2.Response(200, json=body | overrides)


def vendor_error(status: int, text: str = VENDOR_TEXT) -> httpx2.Response:
    return httpx2.Response(
        status, json={"type": "error", "error": {"type": "api_error", "message": text}}
    )


def everything_about(exc: BaseException) -> str:
    """Tudo o que um log ou um traceback poderia mostrar desta excecao."""
    chain = "".join(traceback.format_exception(exc))
    linked = [repr(e) + str(e) for e in (exc.__cause__, exc.__context__) if e is not None]
    return " ".join([str(exc), repr(exc), repr(vars(exc)), chain, *linked])


# --- camadas -------------------------------------------------------------------------------
async def test_tier_maps_to_configured_model_id():
    seen = []

    def handler(request):
        seen.append(json.loads(request.content)["model"])
        return ok(request)

    provider = make_provider(handler)
    cheap = await provider.complete(make_request(tier="cheap"))
    capable = await provider.complete(make_request(tier="capable"))
    assert seen == ["modelo-barato", "modelo-capaz"]
    assert (cheap.model, capable.model) == ("modelo-barato", "modelo-capaz")


def test_unknown_task_has_no_tier():
    with pytest.raises(KeyError):
        tier_for("tarefa_inexistente")


def test_task_tiers_follow_the_definitions():
    cheap = {"generation_flashcards", "generation_mindmap", "json_repair"}
    capable = {
        "tutor",
        "generation_summary",
        "generation_guide",
        "generation_exam_review",
        "generation_exercises",
        "generation_simulado",
        "recording_summary",
    }
    assert set(TASK_TIERS) == cheap | capable
    assert {task for task in TASK_TIERS if tier_for(task) == "cheap"} == cheap


# --- requisicao e resposta -----------------------------------------------------------------
async def test_request_builds_system_text_and_base64_image_blocks():
    seen = []

    def handler(request):
        seen.append(request)
        return ok(request)

    image = b"\x89PNG\r\n\x1a\nbytes"
    await make_provider(handler).complete(
        make_request(
            messages=[
                LLMMessage(
                    "user",
                    [
                        LLMBlock("image", mime="image/png", data=image),
                        LLMBlock("text", text="Confira"),
                    ],
                ),
                LLMMessage("assistant", [LLMBlock("text", text="Certo")]),
                LLMMessage("user", [LLMBlock("text", text="E agora?")]),
            ]
        )
    )
    body = json.loads(seen[0].content)
    source = {
        "type": "base64",
        "media_type": "image/png",
        "data": base64.b64encode(image).decode(),
    }
    assert body == {
        "model": "modelo-capaz",
        "max_tokens": 100 + 4096,
        "output_config": {"effort": "medium"},
        "system": "Voce e um tutor.",
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "image", "source": source},
                    {"type": "text", "text": "Confira"},
                ],
            },
            {"role": "assistant", "content": [{"type": "text", "text": "Certo"}]},
            {"role": "user", "content": [{"type": "text", "text": "E agora?"}]},
        ],
    }
    assert any(KEY in value for value in seen[0].headers.values())


async def test_temperature_is_never_sent_because_the_api_rejects_it():
    seen = []

    def handler(request):
        seen.append(json.loads(request.content))
        return ok(request)

    await make_provider(handler).complete(make_request(temperature=0.2))
    assert "temperature" not in seen[0]


@pytest.mark.parametrize(
    ("tier", "effort", "sent_effort", "headroom"),
    [
        ("cheap", None, "low", 1024),
        ("capable", None, "medium", 4096),
        ("cheap", "high", "high", 8192),
        ("capable", "low", "low", 1024),
        ("cheap", "medium", "medium", 4096),
    ],
)
async def test_effort_and_output_budget_are_sent(tier, effort, sent_effort, headroom):
    seen = []

    def handler(request):
        seen.append(json.loads(request.content))
        return ok(request)

    request = make_request(tier=tier, effort=effort, max_tokens=400)
    assert output_budget(request) == 400 + headroom
    await make_provider(handler).complete(request)
    assert seen[0]["output_config"] == {"effort": sent_effort}
    assert seen[0]["max_tokens"] == output_budget(request)
    assert request.max_tokens == 400  # continua sendo o tamanho visivel


async def test_usage_tokens_parsed_into_result():
    def handler(request):
        return ok(
            request,
            model="modelo-capaz-real",
            content=[
                {"type": "thinking", "thinking": "raciocinio", "signature": "s"},
                {"type": "text", "text": "Parte 1. "},
                {"type": "text", "text": "Parte 2."},
            ],
            stop_reason="max_tokens",
            usage={"input_tokens": 123, "output_tokens": 45},
        )

    result = await make_provider(handler).complete(make_request())
    assert result == LLMResult(
        text="Parte 1. Parte 2.",
        input_tokens=123,
        output_tokens=45,
        model="modelo-capaz-real",
        stop_reason="max_tokens",
    )


# --- falhas do fornecedor ------------------------------------------------------------------
@pytest.mark.parametrize("status", [429, 500, 503, 529])
async def test_upstream_429_and_5xx_retry_once_then_provider_error(status, waits, caplog):
    caplog.set_level(logging.DEBUG)
    calls = []

    def handler(request):
        calls.append(request)
        return vendor_error(status)

    with pytest.raises(ProviderError) as info:
        await make_provider(handler).complete(make_request())
    assert len(calls) == 2
    assert len(waits) == 1 and 0 < waits[0] <= 2
    assert str(info.value) == ProviderError.message
    assert VENDOR_TEXT not in everything_about(info.value) + caplog.text
    assert info.value.usage is None


async def test_retry_recovers_after_one_transient_failure(waits):
    calls = []

    def handler(request):
        calls.append(request)
        return vendor_error(529) if len(calls) == 1 else ok(request)

    assert (await make_provider(handler).complete(make_request())).text == "Ola"
    assert len(calls) == 2 and len(waits) == 1


async def test_connection_error_retries_once_then_provider_error(waits):
    calls = []

    def handler(request):
        calls.append(request)
        raise httpx2.ConnectError(VENDOR_TEXT)

    with pytest.raises(ProviderError) as info:
        await make_provider(handler).complete(make_request())
    assert len(calls) == 2 and len(waits) == 1
    assert info.value.usage is None
    assert VENDOR_TEXT not in everything_about(info.value)


@pytest.mark.parametrize("status", [401, 403])
async def test_upstream_401_never_echoes_key(status, waits, caplog):
    caplog.set_level(logging.DEBUG)
    calls = []

    def handler(request):
        calls.append(request)
        return vendor_error(status, f"invalid x-api-key: {KEY}")

    settings = make_settings()
    provider = make_provider(handler)
    with pytest.raises(ProviderError) as info:
        await provider.complete(make_request())
    assert len(calls) == 1 and waits == []
    assert str(info.value) == ProviderError.message
    assert info.value.__cause__ is None and info.value.__context__ is None
    assert info.value.usage is None
    shown = everything_about(info.value) + caplog.text + repr(provider) + repr(vars(provider))
    assert KEY not in shown + repr(settings) + str(settings)
    assert "invalid x-api-key" not in shown


async def test_bad_request_is_not_retried(waits):
    calls = []

    def handler(request):
        calls.append(request)
        return vendor_error(400)

    with pytest.raises(ProviderError):
        await make_provider(handler).complete(make_request())
    assert len(calls) == 1 and waits == []


@pytest.mark.parametrize(
    "response",
    [
        httpx2.Response(200, text=VENDOR_TEXT, headers={"content-type": "text/html"}),
        httpx2.Response(200, text=VENDOR_TEXT, headers={"content-type": "application/json"}),
        httpx2.Response(200, json={"aviso": VENDOR_TEXT}),
    ],
    ids=["html", "json-quebrado", "json-sem-campos"],
)
async def test_malformed_success_body_is_provider_error(response):
    with pytest.raises(ProviderError) as info:
        await make_provider(lambda _: response).complete(make_request())
    assert info.value.usage is None
    assert VENDOR_TEXT not in everything_about(info.value)


THINKING = {"type": "thinking", "thinking": VENDOR_TEXT, "signature": "s"}


@pytest.mark.parametrize(
    ("content", "stop_reason", "error"),
    [
        ([THINKING], "max_tokens", ProviderError),
        ([], "end_turn", ProviderError),
        ([{"type": "text", "text": " \n "}], "end_turn", ProviderError),
        ([], "refusal", ProviderRefused),
        ([{"type": "text", "text": VENDOR_TEXT}], "refusal", ProviderRefused),
    ],
    ids=["so-raciocinio", "vazia", "so-espacos", "recusa-vazia", "recusa-com-texto"],
)
async def test_blank_or_refused_answer_is_error_without_retry(
    content, stop_reason, error, waits, caplog
):
    caplog.set_level(logging.DEBUG)
    calls = []

    def handler(request):
        calls.append(request)
        details = {"type": "refusal", "category": "bio", "explanation": VENDOR_TEXT}
        return ok(
            request,
            model="modelo-da-resposta",
            usage={"input_tokens": 321, "output_tokens": 54},
            content=content,
            stop_reason=stop_reason,
            stop_details=details if stop_reason == "refusal" else None,
        )

    with pytest.raises(ProviderError) as info:
        await make_provider(handler).complete(make_request())
    assert type(info.value) is error and str(info.value) == error.message
    assert len(calls) == 1 and waits == []
    # O fornecedor cobra estes tokens: a cota precisa conhece-los.
    assert info.value.usage == ProviderUsage(321, 54, "modelo-da-resposta")
    assert info.value.__cause__ is None and info.value.__context__ is None
    assert f"motivo={stop_reason}" in caplog.text
    shown = everything_about(info.value) + caplog.text
    assert VENDOR_TEXT not in shown and KEY not in shown


@pytest.mark.parametrize(
    "usage",
    [None, {}, {"input_tokens": 5}, {"input_tokens": None, "output_tokens": 5}, VENDOR_TEXT],
    ids=["nulo", "vazio", "sem-saida", "entrada-nula", "texto"],
)
@pytest.mark.parametrize(
    ("overrides", "error"),
    [
        ({"content": [], "stop_reason": "refusal"}, ProviderRefused),
        ({"content": []}, ProviderError),
        ({}, ProviderError),  # texto bom sem contagem: nao ha como acertar a cota
    ],
    ids=["recusa", "vazia", "com-texto"],
)
async def test_answer_without_numeric_usage_is_error_with_no_usage(usage, overrides, error, waits):
    provider = make_provider(lambda r: ok(r, usage=usage, **overrides))
    with pytest.raises(ProviderError) as info:
        await provider.complete(make_request())
    assert type(info.value) is error and info.value.usage is None
    assert waits == []
    assert VENDOR_TEXT not in everything_about(info.value)


async def test_usage_model_falls_back_to_the_configured_one():
    provider = make_provider(lambda r: ok(r, content=[], model=None))
    with pytest.raises(ProviderError) as info:
        await provider.complete(make_request())
    assert info.value.usage == ProviderUsage(11, 7, "modelo-capaz")


async def test_blank_answer_after_a_transient_failure_is_not_tried_again(waits):
    calls = []

    def handler(request):
        calls.append(request)
        return vendor_error(503) if len(calls) == 1 else ok(request, content=[])

    with pytest.raises(ProviderError):
        await make_provider(handler).complete(make_request())
    assert len(calls) == 2 and len(waits) == 1


async def test_prompt_and_answer_never_reach_the_log(caplog):
    caplog.set_level(logging.DEBUG)
    provider = make_provider(lambda r: ok(r, content=[{"type": "text", "text": "RESPOSTA-X"}]))
    await provider.complete(
        make_request(messages=[LLMMessage("user", [LLMBlock("text", text="PERGUNTA-X")])])
    )
    assert "PERGUNTA-X" not in caplog.text and "RESPOSTA-X" not in caplog.text


async def test_timeout_maps_to_provider_timeout(waits):
    calls = []

    async def slow(request):
        calls.append(request)
        await asyncio.sleep(30)

    def read_timeout(request):
        calls.append(request)
        raise httpx2.ReadTimeout(VENDOR_TEXT)

    # O prazo do config vale para a chamada inteira, mesmo que o transporte nao o aplique.
    provider = make_provider(slow, ai_call_timeout_seconds=1)
    async with asyncio.timeout(5):
        with pytest.raises(ProviderTimeout) as info:
            await provider.complete(make_request())
    assert str(info.value) == ProviderTimeout.message

    with pytest.raises(ProviderTimeout) as info:
        await make_provider(read_timeout).complete(make_request())
    assert VENDOR_TEXT not in everything_about(info.value)
    assert len(calls) == 2 and waits == []  # tempo esgotado nao tenta de novo


def test_client_uses_configured_timeout_and_no_sdk_retries(monkeypatch):
    seen = {}

    class Spy(anthropic.AsyncAnthropic):
        def __init__(self, **kwargs):
            seen.update(kwargs)
            super().__init__(**kwargs)

    monkeypatch.setattr(adapter, "AsyncAnthropic", Spy)
    make_provider(ok, ai_call_timeout_seconds=17)
    assert (seen["api_key"], seen["max_retries"], seen["timeout"]) == (KEY, 0, 17)


async def test_semaphore_limits_concurrent_calls():
    running = peak = 0

    async def handler(request):
        nonlocal running, peak
        running += 1
        peak = max(peak, running)
        await asyncio.sleep(0.01)
        running -= 1
        return ok(request)

    provider = make_provider(handler, ai_max_concurrent_calls=2)
    results = await asyncio.gather(*(provider.complete(make_request()) for _ in range(7)))
    assert len(results) == 7
    assert peak == 2


# --- registro ------------------------------------------------------------------------------
@pytest.mark.parametrize("key", [None, "", "  "])
async def test_missing_key_raises_provider_unavailable_and_route_dependency_answers_503(
    key, monkeypatch
):
    monkeypatch.setattr(registry, "find_spec", lambda name: None)  # sem o pacote, em qualquer lugar
    settings = make_settings(anthropic_api_key=key)
    with pytest.raises(ProviderUnavailable):
        registry.get_llm_provider(settings)

    app = FastAPI()

    @app.get("/llm")
    async def llm_route(llm: LLMDep):
        return {"name": llm.name}

    @app.get("/audio")
    async def audio_route(transcriber: TranscriberDep):
        return {"name": transcriber.name}

    app.dependency_overrides[get_settings] = lambda: settings
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        for path in ("/llm", "/audio"):
            r = await c.get(path)
            assert r.status_code == 503
            assert r.json() == {"detail": ProviderUnavailable.message}


def test_registry_shares_one_provider_per_configuration():
    first = registry.get_llm_provider(make_settings())
    assert isinstance(first, AnthropicProvider) and first.is_test is False
    assert registry.get_llm_provider(make_settings()) is first  # mesmo semaforo no processo
    assert registry.get_llm_provider(make_settings(ai_model_cheap="outro")) is not first
    registry.reset_providers()
    assert registry.get_llm_provider(make_settings()) is not first


def test_echo_only_when_ai_provider_is_echo(monkeypatch):
    monkeypatch.setattr(registry, "find_spec", lambda name: None)
    echo = make_settings(ai_provider="echo", anthropic_api_key=None)
    assert isinstance(registry.get_llm_provider(echo), EchoProvider)
    assert isinstance(registry.get_transcriber_provider(echo), EchoTranscriber)

    default = Settings.model_fields["ai_provider"].default
    assert default == "anthropic"
    # `TRANSCRIBER=echo` sozinho nao produz transcricao de mentira.
    for transcriber in ("faster-whisper", "echo"):
        with pytest.raises(ProviderUnavailable):
            registry.get_transcriber_provider(make_settings(transcriber=transcriber))


# --- echo ----------------------------------------------------------------------------------
def _strings(value) -> list[str]:
    if isinstance(value, str):
        return [value]
    if isinstance(value, dict):
        return [s for v in value.values() for s in _strings(v)]
    if isinstance(value, list):
        return [s for v in value for s in _strings(v)]
    return []


async def test_echo_provider_prefixes_every_output_and_flags_is_test():
    assert TEST_PREFIX == "[TESTE — sem IA real]"
    provider = EchoProvider()
    assert provider.is_test is True
    for task in TASK_TIERS:
        request = make_request(task=task, tier=tier_for(task))
        result = await provider.complete(request)
        assert result == await provider.complete(request)  # deterministico
        assert result.model == "echo" and result.stop_reason == "end_turn"
        assert result.input_tokens > 0 and result.output_tokens > 0
        if task == "tutor":
            texts = [result.text]
        else:
            texts = _strings(json.loads(result.text))
        assert texts and all(t.startswith(TEST_PREFIX) for t in texts), task

    transcriber = EchoTranscriber()
    assert transcriber.is_test is True
    transcript = await transcriber.transcribe(b"audio", language="pt")
    assert len(transcript.segments) == 1
    assert transcript.segments[0].text.startswith(TEST_PREFIX)
    assert transcript.language == "pt"


async def test_echo_json_has_the_shape_of_each_task():
    async def out(task):
        return json.loads((await EchoProvider().complete(make_request(task=task))).text)

    for task in ("generation_summary", "generation_guide", "generation_exam_review"):
        body = await out(task)
        assert set(body["sections"][0]) == {"heading", "text"} and body["title"]
        assert ("checklist" in body) is (task == "generation_exam_review")
    assert set((await out("generation_flashcards"))["cards"][0]) == {"front", "back"}
    root = (await out("generation_mindmap"))["root"]
    assert set(root) == {"label", "children"} and root["children"]
    for task in ("generation_exercises", "generation_simulado"):
        item = (await out(task))["items"][0]
        assert set(item) == {"statement", "choices", "answer_index", "explanation"}
        assert 2 <= len(item["choices"]) <= 5
        assert 0 <= item["answer_index"] < len(item["choices"])
    assert set(await out("recording_summary")) == {
        "summary",
        "concepts",
        "formulas",
        "examples",
        "important_points",
        "review_questions",
        "flashcards",
    }


# --- traducao para HTTP e dependencias -----------------------------------------------------
@pytest.mark.parametrize(
    ("error", "status"),
    [
        (ProviderUnavailable, 503),
        (ProviderTimeout, 504),
        (ProviderError, 502),
        (ProviderRefused, 502),
    ],
)
async def test_provider_errors_become_http_status_with_fixed_message(error, status):
    app = FastAPI()

    @app.get("/x")
    async def route(llm: Annotated[FakeLLM, Depends(lambda: FakeLLM([error()]))]):
        async with provider_errors_to_http():
            await llm.complete(make_request())

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        r = await c.get("/x")
    assert r.status_code == status
    assert r.json() == {"detail": error.message}


async def test_other_errors_pass_through_untranslated():
    with pytest.raises(ZeroDivisionError):
        async with provider_errors_to_http():
            raise ZeroDivisionError


# --- fakes ---------------------------------------------------------------------------------
async def test_fake_llm_follows_script_and_records_requests():
    canned = LLMResult("c", 1, 2, "m", "end_turn")
    fake = FakeLLM(["a", ProviderError(), canned])
    first = make_request(
        messages=[
            LLMMessage(
                "user",
                [LLMBlock("text", text="Olá"), LLMBlock("image", mime="image/png", data=b"GPS")],
            )
        ]
    )
    assert (await fake.complete(first)).text == "a"
    first.messages.clear()  # o registro e uma copia: mudar o original nao o altera
    with pytest.raises(ProviderError):
        await fake.complete(make_request())
    assert await fake.complete(make_request()) is canned
    assert fake.calls == len(fake.requests) == 3
    sent = serialize(fake.requests[0])
    assert "Olá" in sent and "GPS" in sent and json.loads(sent)["task"] == "tutor"
    with pytest.raises(AssertionError):
        await fake.complete(make_request())


async def test_fake_transcriber_returns_result_or_raises():
    result = TranscriptResult(segments=[], duration_ms=0, language="pt")
    fake = FakeTranscriber(result)
    assert await fake.transcribe(b"x", language="pt") is result
    assert fake.calls == 1
    with pytest.raises(ProviderTimeout):
        await FakeTranscriber(ProviderTimeout()).transcribe(b"x", language="pt")


async def test_conftest_fixtures_override_the_app_dependencies(
    app, client, fake_llm, fake_transcriber
):
    @app.get("/_teste/ia")
    async def route(llm: LLMDep, transcriber: TranscriberDep):
        return {
            "same": llm is fake_llm and transcriber is fake_transcriber,
        }

    assert (await client.get("/_teste/ia")).json() == {"same": True}


async def test_suite_never_has_a_real_key(app):
    """Sem as fixtures, a dependencia real responde 503: nenhum teste alcanca a rede."""
    assert app.dependency_overrides == {}
    with pytest.raises(ProviderUnavailable):
        registry.get_llm_provider(get_settings())
    assert get_llm not in app.dependency_overrides
