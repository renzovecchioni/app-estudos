import { useEffect, useState } from "react";

/**
 * Dublê do `expo-audio` (58.0.12), escrito a partir dos tipos e do código nativo instalados. Reproduz o
 * que mais importa para o app: `getStatus()` volta a zero de duração depois de `stop()`; o sistema pode
 * pausar sozinho (`pauseForSystem`) e retomar ao voltar ao app; `stop()` avisa o ouvinte com `isFinished`;
 * `uri` só vale como áudio completo depois de `stop()`.
 */
type Status = { id: string; isFinished: boolean; hasError: boolean; error: string | null; url: string | null };
type Listener = (status: Status) => void;

export const IOSOutputFormat = { MPEG4AAC: "aac " };
export const AudioQuality = { MIN: 0, LOW: 0x20, MEDIUM: 0x40, HIGH: 0x60, MAX: 0x7f };

class FakeRecorder {
  id = "rec";
  uri: string | null = null;
  phase: "idle" | "prepared" | "recording" | "paused" | "stopped" = "idle";
  accumulated = 0;
  since = 0;
  listener: Listener | undefined;

  private duration = () =>
    this.phase === "recording" ? this.accumulated + Date.now() - this.since : this.phase === "paused" ? this.accumulated : 0;

  prepareToRecordAsync = jest.fn(async () => {
    if (mockAudio.prepareError) throw mockAudio.prepareError;
    this.phase = "prepared";
    this.accumulated = 0;
  });
  record = jest.fn(() => {
    if (this.phase !== "prepared" && this.phase !== "paused") return;
    this.since = Date.now();
    this.phase = "recording";
  });
  pause = jest.fn(() => this.systemPause());
  stop = jest.fn(async () => {
    this.phase = "stopped";
    this.uri = mockAudio.uri;
    this.listener?.({ id: this.id, isFinished: true, hasError: false, error: null, url: this.uri });
  });
  getStatus = () => ({
    canRecord: this.phase !== "idle" && this.phase !== "stopped",
    isRecording: this.phase === "recording",
    durationMillis: this.duration(),
    fileSize: mockAudio.fileSize,
    mediaServicesDidReset: false,
    url: this.uri,
  });

  // --- o que o sistema faz por fora do app ---
  systemPause() {
    if (this.phase !== "recording") return;
    this.accumulated = this.duration();
    this.phase = "paused";
  }
  systemResume() {
    if (this.phase === "paused") this.record();
  }
  systemKill() {
    this.phase = "stopped";
    this.listener?.({ id: this.id, isFinished: true, hasError: true, error: "Media services were reset", url: null });
  }
}

/** Controle do dublê pelos testes. `mockReset()` no `beforeEach`. */
export const mockAudio = {
  granted: true,
  canAskAgain: true,
  fileSize: 1_000_000,
  uri: "file:///cache/Audio/aula.m4a" as string | null,
  prepareError: null as Error | null,
  recorder: null as FakeRecorder | null,
  options: null as unknown,
  mockReset() {
    Object.assign(mockAudio, {
      granted: true,
      canAskAgain: true,
      fileSize: 1_000_000,
      uri: "file:///cache/Audio/aula.m4a",
      prepareError: null,
      recorder: null,
      options: null,
    });
    requestRecordingPermissionsAsync.mockClear();
    setAudioModeAsync.mockClear();
  },
};

export const requestRecordingPermissionsAsync = jest.fn(async () => ({
  granted: mockAudio.granted,
  canAskAgain: mockAudio.canAskAgain,
  status: mockAudio.granted ? "granted" : "denied",
  expires: "never",
}));
export const setAudioModeAsync = jest.fn(async (_mode: Record<string, unknown>) => {});

export function useAudioRecorder(options: unknown, listener?: Listener) {
  const [recorder] = useState(() => new FakeRecorder());
  useEffect(() => {
    recorder.listener = listener;
    mockAudio.recorder = recorder;
    mockAudio.options = options;
    // Como no módulo real, o ouvinte é o da montagem: quem o usa não pode depender de valores do render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return recorder;
}
