"""Dubles dos provedores de IA. Guardam cada requisicao para os testes de vazamento."""

import json
from copy import deepcopy
from dataclasses import asdict
from types import EllipsisType

from estudos.modules.ai.providers.base import (
    AudioTooLong,
    LLMRequest,
    LLMResult,
    TranscriptResult,
)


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
    """Devolve sempre `result`, ou o lanca se for excecao; `requests` guarda `(audio, idioma)`.

    `probe` e a duracao medida antes de transcrever: por padrao a do proprio resultado
    (1 s se ele for excecao); `None` se desconhecida. O limite vale como no
    adaptador real: para no primeiro trecho que o passa.
    """

    name = "fake"
    is_test = False

    def __init__(self, result: TranscriptResult | Exception) -> None:
        self.result = result
        self.probe: int | None | EllipsisType = ...
        self.requests: list[tuple[bytes, str]] = []
        self.limits: list[int | None] = []

    @property
    def calls(self) -> int:
        return len(self.requests)

    async def probe_duration_ms(self, audio: bytes) -> int | None:
        if self.probe is not ...:
            return self.probe
        return self.result.duration_ms if isinstance(self.result, TranscriptResult) else 1000

    async def transcribe(
        self, audio: bytes, *, language: str, limit_ms: int | None = None
    ) -> TranscriptResult:
        self.requests.append((audio, language))
        self.limits.append(limit_ms)
        if isinstance(self.result, Exception):
            raise self.result
        for segment in self.result.segments:
            if limit_ms is not None and segment.end_ms > limit_ms:
                raise AudioTooLong
        return self.result


def serialize(request: LLMRequest) -> str:
    """JSON legivel com TUDO o que iria ao provedor, inclusive os bytes das imagens (latin-1)."""
    return json.dumps(
        asdict(request), ensure_ascii=False, indent=2, default=lambda data: data.decode("latin-1")
    )
