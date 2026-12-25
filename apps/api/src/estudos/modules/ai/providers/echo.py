"""Provedor de teste (`AI_PROVIDER=echo`): sem IA e sem rede, com saida fixa e sempre rotulada."""

import json

from estudos.modules.ai.providers.base import (
    LLMRequest,
    LLMResult,
    TranscriptResult,
    TranscriptSegment,
)

TEST_PREFIX = "[TESTE — sem IA real]"


def _t(text: str) -> str:
    return f"{TEST_PREFIX} {text}"


def _document() -> dict:
    return {
        "title": _t("Titulo"),
        "sections": [{"heading": _t("Secao"), "text": _t("Texto da secao.")}],
    }


def _items() -> dict:
    return {
        "items": [
            {
                "statement": _t("Enunciado de exemplo."),
                "choices": [_t("Alternativa A"), _t("Alternativa B")],
                "answer_index": 0,
                "explanation": _t("Explicacao de exemplo."),
            }
        ]
    }


def _note(text: str) -> dict:
    return {"text": _t(text), "refs": [0], "needs_review": False}


# Formato de cada tarefa que devolve JSON (Definicoes da Fase 6). O texto livre e so do `tutor`.
_JSON_OUTPUTS: dict[str, dict] = {
    "generation_summary": _document(),
    "generation_guide": _document(),
    "generation_exam_review": _document() | {"checklist": [_t("Item de revisao")]},
    "generation_flashcards": {"cards": [{"front": _t("Frente"), "back": _t("Verso")}]},
    "generation_mindmap": {
        "root": {
            "label": _t("Tema"),
            "children": [{"label": _t("Subtema"), "children": []}],
        }
    },
    "generation_exercises": _items(),
    "generation_simulado": _items(),
    "recording_summary": {
        "summary": _note("Resumo da aula."),
        "concepts": [_note("Conceito")],
        "formulas": [_note("Formula")],
        "examples": [_note("Exemplo")],
        "important_points": [_note("Ponto importante")],
        "review_questions": [_note("Pergunta de revisao")],
        "flashcards": [
            {"front": _t("Frente"), "back": _t("Verso"), "refs": [0], "needs_review": False}
        ],
    },
    # O formato certo depende do JSON a consertar; o `echo` nunca gera JSON invalido.
    "json_repair": _document(),
}


class EchoProvider:
    name = "echo"
    is_test = True

    async def complete(self, request: LLMRequest) -> LLMResult:
        output = _JSON_OUTPUTS.get(request.task)
        if output is None:
            text = _t("Resposta fixa do provedor de teste.")
        else:
            text = json.dumps(output, ensure_ascii=False)
        sent = request.system + "".join(b.text or "" for m in request.messages for b in m.blocks)
        return LLMResult(
            text=text,
            input_tokens=len(sent) // 3 + 1,
            output_tokens=len(text) // 3 + 1,
            model="echo",
            stop_reason="end_turn",
        )


class EchoTranscriber:
    name = "echo"
    is_test = True

    async def probe_duration_ms(self, audio: bytes) -> int | None:
        return 1000

    async def transcribe(
        self, audio: bytes, *, language: str, limit_ms: int | None = None
    ) -> TranscriptResult:
        segment = TranscriptSegment(
            start_ms=0,
            end_ms=1000,
            text=_t("Transcricao fixa do provedor de teste."),
            avg_logprob=-0.1,
            no_speech_prob=0.0,
        )
        return TranscriptResult(segments=[segment], duration_ms=1000, language=language)
