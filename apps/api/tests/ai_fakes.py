"""Dubles dos provedores de IA. Guardam cada requisicao para os testes de vazamento."""

import json
from copy import deepcopy
from dataclasses import asdict

from estudos.modules.ai.providers.base import LLMRequest, LLMResult, TranscriptResult


class FakeLLM:
    """Responde na ordem de `script`: texto, `LLMResult` pronto ou excecao a lancar.

    `script` pode ser completado depois (`fake.script.append(...)`). Chamada sem resposta
    prevista e erro do teste. Faz o papel do provedor real, por isso `is_test = False`.
    """

    name = "fake"
    is_test = False

    def __init__(self, script: list[str | Exception | LLMResult]) -> None:
        self.script = list(script)
        self.requests: list[LLMRequest] = []

    @property
    def calls(self) -> int:
        return len(self.requests)

    async def complete(self, request: LLMRequest) -> LLMResult:
        self.requests.append(deepcopy(request))
        assert self.script, f"FakeLLM sem resposta prevista para a chamada {self.calls}"
        step = self.script.pop(0)
        if isinstance(step, Exception):
            raise step
        if isinstance(step, LLMResult):
            return step
        return LLMResult(
            text=step, input_tokens=10, output_tokens=5, model="fake-model", stop_reason="end_turn"
        )


class FakeTranscriber:
    """Devolve sempre `result`, ou o lanca se for excecao."""

    name = "fake"
    is_test = False

    def __init__(self, result: TranscriptResult | Exception) -> None:
        self.result = result
        self.calls = 0

    async def transcribe(self, audio: bytes, *, language: str) -> TranscriptResult:
        self.calls += 1
        if isinstance(self.result, Exception):
            raise self.result
        return self.result


def serialize(request: LLMRequest) -> str:
    """JSON legivel com TUDO o que iria ao provedor, inclusive os bytes das imagens (latin-1)."""
    return json.dumps(
        asdict(request), ensure_ascii=False, indent=2, default=lambda data: data.decode("latin-1")
    )
