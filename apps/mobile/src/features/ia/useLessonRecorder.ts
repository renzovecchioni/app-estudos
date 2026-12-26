import { setAudioModeAsync, useAudioRecorder, type RecordingStatus as RecorderStatus } from "expo-audio";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";

import { useDeleteRecording, useSaveNotes, useUploadAudio } from "@/api/ai";
import { ApiError } from "@/api/client";
import type { RecordingNote } from "@/api/types";
import { discardAudio, discardOldLessonAudio } from "@/lib/lessonAudio";
import { toFormData, type PickedFile } from "@/lib/upload";

import { loadAudio, RECORDING_OPTIONS } from "./audio";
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

/** Quanto esperar o aviso de fim do gravador: no Android só ele conta que o arquivo não fechou direito. */
const FINISHED_WAIT_MS = 2000;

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
  /** O arquivo local não pôde ser apagado: a tela não pode dizer que ele foi. */
  const [leftover, setLeftover] = useState(false);
  const [serverLeft, setServerLeft] = useState(false);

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
  /** O gravador já avisou que terminou, e quem espera por isso. */
  const ended = useRef(false);
  const onEnded = useRef<() => void>(() => {});
  /** Até onde o gravador foi aberto: só se para o que foi aberto. */
  const opened = useRef<"no" | "prepared" | "started">("no");
  const fileUri = useRef<string | null>(null);
  /** Montagem atual da tela (0 = desmontada). Depois de cada espera, quem não é mais dela desiste. */
  const mount = useRef(0);
  const mounts = useRef(0);
  /** Abrir e fechar o microfone, um de cada vez: a limpeza de uma montagem não desliga a seguinte. */
  const turn = useRef<Promise<void>>(Promise.resolve());
  const opening = useRef(0);

  const isCurrent = (token: number) => token !== 0 && token === mount.current;
  const gone = (token: number) => !isCurrent(token) || cancelled.current;

  const go = (event: RecorderEvent) => {
    now.current = nextState(now.current, event);
    setState(now.current);
  };

  const onStatus = useRef<(status: RecorderStatus) => void>(() => {});
  const recorder = useAudioRecorder(RECORDING_OPTIONS, (status) => onStatus.current(status));
  // `url` é a única prova de que o arquivo fechou: o Android engole a falha do `stop()` e só avisa aqui
  // (`hasError`, sem `url`); o iOS, ao reiniciar o serviço de áudio, avisa SEM erro e sem `url`, já com
  // um gravador novo (arquivo vazio) no mesmo caminho.
  onStatus.current = (status) => {
    if (!status.isFinished || now.current === "idle" || now.current === "uploaded") return;
    if (!status.url) lost.current = true;
    ended.current = true;
    onEnded.current();
    // Terminou sem ninguém pedir (o sistema derrubou o gravador): aproveita o arquivo, se sobrou.
    if (now.current === "recording" || now.current === "paused") void finish();
    else if (lost.current && audio.current) {
      abort.current?.abort();
      setSendError(null);
      giveUp(TEXT.lost);
    }
  };

  /** Tira o áudio do aparelho e anota se não deu. */
  function dropAudio(): boolean {
    audio.current = null;
    const done = !fileUri.current || discardAudio(fileUri.current);
    if (done) fileUri.current = null;
    setLeftover(!done);
    return done;
  }

  /** Este áudio nunca poderá ser enviado: não há por que guardá-lo. */
  function giveUp(reason: string) {
    setBlocked(reason);
    dropAudio();
  }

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
    const token = mount.current;
    if (!isCurrent(token) || opening.current === token || now.current !== "idle") return;
    opening.current = token;
    setStarting(true);
    setMicError(null);
    turn.current = turn.current.then(() => open(token));
    await turn.current;
    if (!isCurrent(token)) return;
    opening.current = 0;
    setStarting(false);
  }

  /** Se a tela sair no meio, só para: a limpeza dela, já na fila de `turn`, solta o que foi aberto. */
  async function open(token: number) {
    if (!isCurrent(token)) return;
    try {
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      if (!isCurrent(token)) return;
      discardOldLessonAudio();
      opened.current = "prepared";
      await recorder.prepareToRecordAsync();
      fileUri.current = recorder.uri;
      if (!isCurrent(token)) return;
      recorder.record();
      opened.current = "started";
      go("start");
    } catch {
      // Solta o que ficou meio aberto: preparar duas vezes seguidas falha no Android.
      await stopRecorder();
      if (isCurrent(token)) setMicError(TEXT.mic);
    }
  }

  async function stopRecorder() {
    const was = opened.current;
    opened.current = "no";
    if (was !== "no") {
      try {
        // Na web, parar um MediaRecorder que nunca gravou não resolve nem solta o microfone.
        if (was === "prepared" && Platform.OS === "web") recorder.record();
        await recorder.stop();
        fileUri.current = recorder.uri ?? fileUri.current; // na web o endereço só existe agora
      } catch {
        // já parado ou já liberado
      }
    }
    await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
  }

  /** O aviso de fim pode chegar depois de `stop()`; sem ele em tempo, vale a conferência do arquivo. */
  async function waitEnded() {
    if (ended.current) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await new Promise<void>((resolve) => {
      onEnded.current = resolve;
      timer = setTimeout(resolve, FINISHED_WAIT_MS);
    });
    clearTimeout(timer);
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
    const token = mount.current;
    noteElapsed(readRecorder()?.durationMillis ?? 0);
    addNote(); // o que estava digitado também é nota
    go("stop");
    await stopRecorder();
    await waitEnded();
    if (gone(token)) return;
    let file: PickedFile | null = null;
    try {
      if (!lost.current && fileUri.current) file = await loadAudio(fileUri.current, readRecorder()?.fileSize ?? 0);
    } catch {
      // sem arquivo legível: perdido
    }
    if (gone(token)) return;
    // `lost` de novo: o aviso pode ter chegado durante a leitura.
    if (lost.current || !file?.size) return giveUp(TEXT.lost);
    if (file.size > MAX_AUDIO_BYTES) return giveUp(TEXT.tooBig);
    audio.current = file;
    await send();
  }

  /** Notas primeiro (o servidor as trava ao receber o áudio), depois o áudio. Também é o "Tentar de novo". */
  async function send() {
    const file = audio.current;
    const token = mount.current;
    if (!file || busy.current || gone(token)) return;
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
      if (gone(token)) return;
      if (!alreadySent && !lost.current) {
        await upload.mutateAsync({
          recordingId,
          form: toFormData(file),
          durationMs: declaredDuration(elapsed.current),
          onProgress: setProgress,
          signal: controller.signal,
        });
      }
      if (gone(token)) return;
      if (lost.current) return go("fail"); // o motivo já está em `blocked`
      dropAudio();
      setCancelStep(null);
      go("uploaded");
    } catch (error) {
      if (gone(token)) return;
      if (!lost.current) setSendError(error);
      go("fail");
    } finally {
      if (isCurrent(token)) busy.current = false;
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
    const localGone = dropAudio();
    const serverGone = await remove.mutateAsync(recordingId).then(
      () => true,
      () => false,
    );
    setServerLeft(!serverGone);
    setCancelStep(localGone && serverGone ? "done" : "failed");
  }

  /** Sem conseguir apagar tudo, o aluno ainda pode sair. */
  const leaveAnyway = () => setCancelStep("done");

  const syncRef = useRef(sync);
  syncRef.current = sync;

  /** A tela saiu: solta o microfone (na web ninguém mais o faria) e não deixa a aula no aparelho. */
  async function close() {
    await stopRecorder();
    dropAudio();
  }

  useEffect(() => {
    mount.current = ++mounts.current;
    void begin();
    return () => {
      mount.current = 0;
      abort.current?.abort();
      now.current = "idle";
      busy.current = false;
      turn.current = turn.current.then(close);
    };
    // só na abertura e na saída da tela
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
    state, starting, elapsedMs, notes, draft, progress, micError, notice, blocked, sendError, cancelStep, leftover, serverLeft,
    begin, pause, resume, finish, send, addNote, removeNote, setDraft, askCancel, keep, discard, leaveAnyway,
  };
}
