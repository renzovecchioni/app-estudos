"""Transcricao local com `faster-whisper` (extra opcional `transcription`).

Nada pesado acontece ao importar este modulo: o pacote e o modelo so sao carregados no primeiro
audio (e o modelo e baixado ai, se ainda nao estiver em `WHISPER_MODEL_DIR`).
"""

import asyncio
import io
import logging
import threading

from estudos.modules.ai.providers.base import (
    AudioTooLong,
    ProviderUnavailable,
    TranscriptResult,
    TranscriptSegment,
)

log = logging.getLogger(__name__)

# Um modelo por processo e por configuracao: o registro cria um adaptador a cada chamada.
_models: dict[tuple, object] = {}
_models_lock = threading.Lock()


def _load_engine():
    """Importa o pacote so quando preciso: ele e pesado e pode nao estar instalado."""
    try:
        import faster_whisper
    except ImportError:
        faster_whisper = None
    if faster_whisper is None:
        raise ProviderUnavailable
    return faster_whisper


def reset_models() -> None:
    """Esquece os modelos carregados (testes)."""
    with _models_lock:
        _models.clear()


class _Abandoned(Exception):
    """Ninguem mais espera esta transcricao: a thread termina."""


class FasterWhisperTranscriber:
    name = "faster-whisper"
    is_test = False

    def __init__(
        self, model_name: str, device: str, compute_type: str, model_dir: str | None
    ) -> None:
        self._model_name = model_name
        self._device = device
        self._compute_type = compute_type
        self._model_dir = model_dir

    def _model(self):
        key = (self._model_name, self._device, self._compute_type, self._model_dir)
        with _models_lock:  # duas threads ao mesmo tempo: a segunda espera a carga da primeira
            if key not in _models:
                _models[key] = _load_engine().WhisperModel(
                    self._model_name,
                    device=self._device,
                    compute_type=self._compute_type,
                    download_root=self._model_dir,
                )
            return _models[key]

    async def probe_duration_ms(self, audio: bytes) -> int | None:
        return await asyncio.to_thread(self._probe, audio)

    def _probe(self, audio: bytes) -> int | None:
        """So os metadados do container. Arquivo ilegivel conta como duracao desconhecida: quem
        diz que ele nao presta e a transcricao."""
        try:
            import av  # vem com o `faster-whisper`

            with av.open(io.BytesIO(audio)) as container:
                duration = container.duration  # microssegundos
        except Exception as exc:
            log.warning("duracao do audio nao lida: %s", type(exc).__name__)
            return None
        return duration // 1000 if duration is not None and duration > 0 else None

    async def transcribe(
        self, audio: bytes, *, language: str, limit_ms: int | None = None
    ) -> TranscriptResult:
        abandoned = threading.Event()
        try:
            return await asyncio.to_thread(self._run, audio, language, limit_ms, abandoned)
        finally:
            # Prazo ou cancelamento nao matam a thread: ela confere isto a cada trecho.
            abandoned.set()

    def _run(
        self, audio: bytes, language: str, limit_ms: int | None, abandoned: threading.Event
    ) -> TranscriptResult:
        # `segments` e um gerador: cada trecho so e calculado quando pedido.
        segments, info = self._model().transcribe(io.BytesIO(audio), language=language)
        total_ms = None if info.duration is None else round(info.duration * 1000)
        if limit_ms is not None and total_ms is not None and total_ms > limit_ms:
            raise AudioTooLong
        out: list[TranscriptSegment] = []
        for segment in segments:
            if abandoned.is_set():
                raise _Abandoned
            start_ms, end_ms = round(segment.start * 1000), round(segment.end * 1000)
            if total_ms is not None:  # o modelo pode marcar o fim depois do fim do audio
                start_ms, end_ms = min(start_ms, total_ms), min(end_ms, total_ms)
            if limit_ms is not None and end_ms > limit_ms:
                raise AudioTooLong
            out.append(
                TranscriptSegment(
                    start_ms, end_ms, segment.text, segment.avg_logprob, segment.no_speech_prob
                )
            )
        if total_ms is None:
            total_ms = out[-1].end_ms if out else 0
        return TranscriptResult(segments=out, duration_ms=total_ms, language=info.language)
