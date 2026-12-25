"""Transcricao local com `faster-whisper` (extra opcional `transcription`)."""

from estudos.modules.ai.providers.base import ProviderUnavailable, TranscriptResult


def _load_engine():
    """Importa o pacote so quando preciso: ele e pesado e pode nao estar instalado."""
    try:
        import faster_whisper
    except ImportError:
        faster_whisper = None
    if faster_whisper is None:
        raise ProviderUnavailable
    return faster_whisper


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

    async def transcribe(self, audio: bytes, *, language: str) -> TranscriptResult:
        _load_engine()
        # A transcricao em si entra na Task 12 da Fase 6; ate la, indisponivel.
        raise ProviderUnavailable
