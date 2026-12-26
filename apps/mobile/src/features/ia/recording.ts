import type { RecordingNote } from "@/api/types";

/** Tetos do servidor (`ai/schemas.py` e `files/service.py`). */
export const MAX_MINUTES = 120;
export const MAX_DURATION_MS = MAX_MINUTES * 60_000;
export const MAX_NOTES = 200;
export const MAX_AUDIO_BYTES = 40 * 1024 * 1024;

/** O aviso de que o limite está perto. */
export const WARN_MINUTES = 110;
/** Tamanho de uma nota no app. O servidor aceita até 500; durante a aula, nota é lembrete curto. */
export const NOTE_MAX_CHARS = 200;

export type RecorderState = "idle" | "recording" | "paused" | "stopped" | "uploading" | "uploaded" | "failed";
export type RecorderEvent = "start" | "pause" | "resume" | "stop" | "upload" | "uploaded" | "fail";


/** As únicas transições que existem; `failed` volta a `uploading` com o mesmo arquivo. */
const TRANSITIONS: Record<RecorderState, Partial<Record<RecorderEvent, RecorderState>>> = {
  idle: { start: "recording" },
  recording: { pause: "paused", stop: "stopped" },
  paused: { resume: "recording", stop: "stopped" },
  stopped: { upload: "uploading" },
  uploading: { uploaded: "uploaded", fail: "failed" },
  uploaded: {},
  failed: { upload: "uploading" },
};

/**
 * Próximo estado. Evento que não vale no estado atual devolve o MESMO estado, sem lançar: toque atrasado
 * e aviso do sistema fora de hora são normais e não podem derrubar a tela no meio da aula.
 */
export const nextState = (state: RecorderState, event: RecorderEvent): RecorderState => TRANSITIONS[state][event] ?? state;

const clampMs = (ms: number) => Math.min(MAX_DURATION_MS, Math.max(0, Math.round(ms)));

/** Duração declarada ao servidor: inteiro de 1 ms ao limite. */
export const declaredDuration = (elapsedMs: number): number => Math.max(1, clampMs(elapsedMs));

/** "05:09" ou "1:05:09". */
export function formatElapsed(ms: number): string {
  const total = Math.floor(Math.max(0, ms) / 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(total / 3600);
  const rest = `${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
  return hours > 0 ? `${hours}:${rest}` : rest;
}

/** Só espaços e caracteres invisíveis: o servidor recusa a nota (422). */
const BLANK = /^[\s\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]*$/;
/** NUL e metade solta de emoji: o servidor também recusa. */
const UNSTORABLE = /^[\u0000\uD800-\uDFFF]$/;

/** Nota no instante da gravação, no formato do servidor; `null` se não sobra texto. */
export function noteAt(elapsedMs: number, text: string): RecordingNote | null {
  // `Array.from` separa por caractere: o corte não parte um emoji ao meio.
  const clean = Array.from(text.trim())
    .filter((c) => !UNSTORABLE.test(c))
    .slice(0, NOTE_MAX_CHARS)
    .join("");
  return BLANK.test(clean) ? null : { t_ms: clampMs(elapsedMs), text: clean };
}

export const shouldWarnLimit = (elapsedMs: number): boolean => elapsedMs >= WARN_MINUTES * 60_000;
export const shouldAutoStop = (elapsedMs: number): boolean => elapsedMs >= MAX_DURATION_MS;
