import { useEffect, useState } from "react";

import { mockDisk } from "./expo-file-system";

/**
 * Dublê do `expo-audio` (58.0.12), escrito a partir dos tipos e do código nativo instalados. Reproduz o
 * que mais importa para o app: `getStatus()` volta a zero de duração depois de `stop()`; o sistema pode
 * pausar sozinho (`pauseForSystem`) e retomar ao voltar ao app; `uri` aponta para o arquivo desde o preparo.
 * O aviso `isFinished` de `stop()` chega DEPOIS da promessa, como no Android (`mainQueue.launch`).
 */
type Status = {
  id: string;
  isFinished: boolean;
  hasError: boolean;
  error: string | null;
  url: string | null;
  mediaServicesDidReset?: boolean;
};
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
    if (mockAudio.prepareGate) await mockAudio.prepareGate;
    if (mockAudio.prepareError) throw mockAudio.prepareError;
    this.uri = mockAudio.uri;
    if (this.uri) mockDisk.files.add(this.uri);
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
    // Android (`stopRecording`): a exceção do `MediaRecorder.stop()` é engolida; a promessa resolve, `uri`
    // e o arquivo continuam lá, e só este aviso conta a falha.
    const failed = mockAudio.stopFails;
    const status: Status = {
      id: this.id,
      isFinished: true,
      hasError: failed,
      error: failed ? "stop failed." : null,
      url: failed ? null : this.uri,
    };
    setTimeout(() => this.listener?.(status), mockAudio.eventDelay);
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
  /**
   * iOS (`handleMediaServicesReset`): o sistema derruba o áudio, o módulo prepara outro gravador no MESMO
   * caminho e avisa sem erro e sem `url`. `uri` segue válida, de um arquivo quase vazio.
   */
  systemReset() {
    this.phase = "prepared";
    this.accumulated = 0;
    mockAudio.fileSize = 28;
    this.listener?.({ id: this.id, isFinished: true, hasError: false, error: null, url: null, mediaServicesDidReset: true });
  }
  /** O mesmo caso quando nem preparar de novo dá certo. */
  systemResetFailed() {
    this.phase = "stopped";
    this.listener?.({
      id: this.id,
      isFinished: true,
      hasError: true,
      error: "Media services were reset by the system",
      url: null,
      mediaServicesDidReset: true,
    });
  }
}

/** Controle do dublê pelos testes. `mockReset()` no `beforeEach`. */
export const mockAudio = {
  granted: true,
  canAskAgain: true,
  fileSize: 1_000_000,
  uri: "file:///cache/Audio/aula.m4a" as string | null,
  prepareError: null as Error | null,
  /** Segura `prepareToRecordAsync` até a promessa resolver. */
  prepareGate: null as Promise<void> | null,
  /** O `MediaRecorder.stop()` do Android falhou. */
  stopFails: false,
  /** Atraso do aviso `isFinished` depois de `stop()`. */
  eventDelay: 0,
  recorder: null as FakeRecorder | null,
  options: null as unknown,
  mockReset() {
    Object.assign(mockAudio, {
      granted: true,
      canAskAgain: true,
      fileSize: 1_000_000,
      uri: "file:///cache/Audio/aula.m4a",
      prepareError: null,
      prepareGate: null,
      stopFails: false,
      eventDelay: 0,
      recorder: null,
      options: null,
    });
    mockDisk.mockReset();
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
