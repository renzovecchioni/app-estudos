import { setAudioModeAsync, useAudioRecorder, type RecordingStatus as RecorderStatus } from "expo-audio";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";

import { useDeleteRecording, useSaveNotes, useUploadAudio } from "@/api/ai";
import { ApiError } from "@/api/client";
import type { RecordingNote } from "@/api/types";
import { toFormData, type PickedFile } from "@/lib/upload";

import { loadAudio, RECORDING_OPTIONS, releaseAudio } from "./audio";
import {
  declaredDuration,
  MAX_AUDIO_BYTES,
  MAX_NOTES,
  nextState,
  noteAt,
  shouldAutoStop,
  type RecorderEvent,
  type RecorderState,
} from "./recording";

const KEEP_AWAKE_TAG = "gravar-aula";
/** De quanto em quanto tempo o estado real do gravador é lido. */
const POLL_MS = 500;
/** Folga para o índice que o MP4 grava ao fechar o arquivo. */
const CLOSING_BYTES = 1024 * 1024;

const TEXT = {
  mic: "Não foi possível abrir o microfone. Feche outros apps que o estejam usando e tente de novo.",
  interrupted:
    "A gravação ficou pausada enquanto o app estava fora da tela ou o sistema usava o microfone. Esse trecho da aula não foi gravado.",
  lost: "O sistema interrompeu a gravação e o áudio se perdeu. Descarte esta gravação e comece outra.",
  tooBig: "O áudio passou de 40 MB e não pode ser enviado. Descarte esta gravação e grave em partes menores.",
  sizeLimit: "A gravação chegou ao tamanho máximo e parou sozinha.",
  timeLimit: "A gravação chegou a 120 minutos e parou sozinha.",
};

export type CancelStep = null | "confirm" | "deleting" | "failed" | "done";

/**
 * Uma aula, do microfone ao envio. O gravador é a fonte da verdade: o estado da tela é conferido com
 * `getStatus()` a cada meio segundo e ao voltar ao app, porque o sistema pausa a gravação por conta
 * própria (app fora da tela, ligação) e o módulo a retoma sozinho na volta.
 */
export function useLessonRecorder(recordingId: string) {
  const saveNotes = useSaveNotes();
  const upload = useUploadAudio();
  const remove = useDeleteRecording();

  const [state, setState] = useState<RecorderState>("idle");
  const [starting, setStarting] = useState(true);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [notes, setNotes] = useState<RecordingNote[]>([]);
  const [draft, setDraft] = useState("");
  const [progress, setProgress] = useState(0);
  const [micError, setMicError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** Motivo pelo qual este áudio nunca poderá ser enviado. */
  const [blocked, setBlocked] = useState<string | null>(null);
  const [sendError, setSendError] = useState<unknown>(null);
  const [cancelStep, setCancelStep] = useState<CancelStep>(null);

  // Lidos por temporizador e avisos do sistema: o valor de agora, não o do render que os criou.
  const now = useRef<RecorderState>("idle");
  const elapsed = useRef(0);
  const live = useRef({ notes, draft });
  live.current = { notes, draft };
  const audio = useRef<PickedFile | null>(null);
  const bySystem = useRef(false);
  const lost = useRef(false);
  const cancelled = useRef(false);
  const busy = useRef(false);
  const abort = useRef<AbortController | null>(null);

  const go = (event: RecorderEvent) => {
    now.current = nextState(now.current, event);
    setState(now.current);
  };

  const onStatus = useRef<(status: RecorderStatus) => void>(() => {});
  const recorder = useAudioRecorder(RECORDING_OPTIONS, (status) => onStatus.current(status));
  // Terminou sem ninguém pedir (o sistema derrubou o gravador): aproveita o arquivo, se sobrou.
  onStatus.current = (status) => {
    if (!status.isFinished || (now.current !== "recording" && now.current !== "paused")) return;
    if (status.hasError && !status.url) lost.current = true;
    void finish();
  };

  function readRecorder() {
    try {
      return recorder.getStatus();
    } catch {
      return null; // gravador já liberado
    }
  }

  function noteElapsed(ms: number) {
    // Depois de parar o gravador informa zero: o tempo da aula só anda para a frente.
    if (ms <= elapsed.current) return;
    elapsed.current = ms;
    setElapsedMs(ms);
  }

  async function begin() {
    if (busy.current || now.current !== "idle") return;
    busy.current = true;
    setStarting(true);
    setMicError(null);
    try {
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      go("start");
    } catch {
      // Solta o que ficou meio aberto: preparar duas vezes seguidas falha no Android.
      await stopRecorder();
      setMicError(TEXT.mic);
    } finally {
      busy.current = false;
      setStarting(false);
    }
  }

  async function stopRecorder() {
    try {
      await recorder.stop();
    } catch {
      // já parado
    }
    await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
  }

  function sync() {
    if (now.current !== "recording" && now.current !== "paused") return;
    const status = readRecorder();
    if (!status) return;
    noteElapsed(status.durationMillis);
    if (now.current === "recording" && !status.isRecording) {
      bySystem.current = true;
      setNotice(TEXT.interrupted);
      go("pause");
    } else if (now.current === "paused" && bySystem.current && status.isRecording) {
      bySystem.current = false;
      go("resume");
    }
    if (shouldAutoStop(elapsed.current)) {
      setNotice(TEXT.timeLimit);
      void finish();
    } else if (status.fileSize >= MAX_AUDIO_BYTES - CLOSING_BYTES) {
      setNotice(TEXT.sizeLimit);
      void finish();
    }
  }

  function pause() {
    if (now.current !== "recording") return;
    recorder.pause();
    bySystem.current = false;
    go("pause");
  }

  function resume() {
    if (now.current !== "paused") return;
    try {
      recorder.record();
    } catch {
      setNotice(TEXT.mic);
      return;
    }
    bySystem.current = false;
    // Se o sistema ainda segura o microfone, `sync` volta a mostrar "Pausada".
    go("resume");
  }

  function addNote() {
    const note = noteAt(elapsed.current, live.current.draft);
    const current = live.current.notes;
    const next = note && current.length < MAX_NOTES ? [...current, note] : current;
    live.current = { notes: next, draft: "" };
    setNotes(next);
    setDraft("");
  }

  const removeNote = (index: number) => setNotes((list) => list.filter((_, i) => i !== index));

  /** Para, confere o arquivo e envia. */
  async function finish() {
    if (now.current !== "recording" && now.current !== "paused") return;
    noteElapsed(readRecorder()?.durationMillis ?? 0);
    addNote(); // o que estava digitado também é nota
    go("stop");
    await stopRecorder();
    if (cancelled.current) return;
    try {
      if (lost.current || !recorder.uri) throw new Error("sem áudio");
      audio.current = await loadAudio(recorder.uri, readRecorder()?.fileSize ?? 0);
    } catch {
      setBlocked(TEXT.lost);
      return;
    }
    if ((audio.current.size ?? 0) > MAX_AUDIO_BYTES) {
      setBlocked(TEXT.tooBig);
      return;
    }
    await send();
  }

  /** Notas primeiro (o servidor as trava ao receber o áudio), depois o áudio. Também é o "Tentar de novo". */
  async function send() {
    const file = audio.current;
    if (!file || busy.current || cancelled.current) return;
    busy.current = true;
    const controller = new AbortController();
    abort.current = controller;
    setSendError(null);
    setProgress(0);
    go("upload");
    try {
      const alreadySent = await saveNotes.mutateAsync({ recordingId, notes: live.current.notes }).then(
        () => false,
        (error: unknown) => {
          // 409 nas notas só acontece com o áudio já recebido: uma tentativa anterior chegou.
          if (error instanceof ApiError && error.status === 409) return true;
          throw error;
        },
      );
      if (!alreadySent) {
        await upload.mutateAsync({
          recordingId,
          form: toFormData(file),
          durationMs: declaredDuration(elapsed.current),
          onProgress: setProgress,
          signal: controller.signal,
        });
      }
      if (cancelled.current) return;
      releaseAudio(file.uri);
      audio.current = null;
      setCancelStep(null);
      go("uploaded");
    } catch (error) {
      if (cancelled.current) return;
      setSendError(error);
      go("fail");
    } finally {
      busy.current = false;
    }
  }

  const askCancel = () => {
    if (now.current !== "uploaded") setCancelStep((step) => step ?? "confirm");
  };
  const keep = () => setCancelStep(null);

  /** Descarta tudo: microfone, envio em curso, áudio local e o cadastro no servidor. */
  async function discard() {
    if (now.current === "uploaded") return;
    cancelled.current = true;
    setCancelStep("deleting");
    abort.current?.abort();
    if (now.current === "recording" || now.current === "paused") {
      go("stop");
      await stopRecorder();
    }
    const uri = audio.current?.uri ?? recorder.uri;
    if (uri) releaseAudio(uri);
    audio.current = null;
    try {
      await remove.mutateAsync(recordingId);
      setCancelStep("done");
    } catch {
      setCancelStep("failed");
    }
  }

  /** Sem conseguir apagar no servidor, o aluno ainda pode sair. */
  const leaveAnyway = () => setCancelStep("done");

  const syncRef = useRef(sync);
  syncRef.current = sync;
  useEffect(() => {
    void begin();
    // só na abertura da tela
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const listening = state === "recording" || state === "paused";
  useEffect(() => {
    if (!listening) return;
    const timer = setInterval(() => syncRef.current(), POLL_MS);
    // No celular sair do app sempre pausa; o módulo pode já ter retomado quando o JS acorda, então a
    // falha na gravação é anotada na saída. Na web a aba escondida continua gravando.
    let away = false;
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "background" && Platform.OS !== "web" && now.current === "recording") away = true;
      if (next !== "active") return;
      if (away) setNotice(TEXT.interrupted);
      away = false;
      syncRef.current();
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [listening]);

  // A tela apagada pausaria a gravação e poderia derrubar o envio.
  const awake = state === "recording" || (state === "stopped" && !blocked) || state === "uploading";
  useEffect(() => {
    if (!awake) return;
    activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
    return () => {
      deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
    };
  }, [awake]);

  return {
    state, starting, elapsedMs, notes, draft, progress, micError, notice, blocked, sendError, cancelStep,
    begin, pause, resume, finish, send, addNote, removeNote, setDraft, askCancel, keep, discard, leaveAnyway,
  };
}
