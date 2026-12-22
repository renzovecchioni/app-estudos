import AsyncStorage from "@react-native-async-storage/async-storage";

import type { FocusConfig } from "./focus";
import { pause, type Stopwatch } from "./stopwatch";

/** Sessão de estudo em andamento, guardada para sobreviver ao fechamento do app. */
export type ActiveSnapshot = {
  subjectId: string;
  config: FocusConfig;
  watch: Stopwatch;
  clientId: string;
  interruptions: number;
  /** Instante (ms) em que o snapshot foi gravado. */
  savedAt: number;
};

const KEY = "estudos.activeSession.v1";

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function isSnapshot(v: unknown): v is ActiveSnapshot {
  if (typeof v !== "object" || v === null) return false;
  const s = v as Record<string, unknown>;
  const w = s.watch as Record<string, unknown> | undefined;
  const c = s.config as Record<string, unknown> | undefined;
  return (
    typeof s.subjectId === "string" &&
    typeof s.clientId === "string" &&
    isNumber(s.interruptions) &&
    isNumber(s.savedAt) &&
    !!w &&
    (w.startedAt === null || isNumber(w.startedAt)) &&
    (w.runningSince === null || isNumber(w.runningSince)) &&
    isNumber(w.accumulatedMs) &&
    !!c &&
    (c.method === "free" || c.method === "pomodoro" || c.method === "custom") &&
    (c.plannedSeconds === null || isNumber(c.plannedSeconds)) &&
    typeof c.goal === "string"
  );
}

/** Gravar é melhor esforço: se o armazenamento falhar, a sessão segue só em memória. */
export async function saveActive(s: ActiveSnapshot): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // sem espaço ou sem acesso ao armazenamento: nada a fazer além de não derrubar a tela
  }
}

export async function loadActive(): Promise<ActiveSnapshot | null> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isSnapshot(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function clearActive(): Promise<void> {
  try {
    await AsyncStorage.removeItem(KEY);
  } catch {
    // idem saveActive
  }
}

/**
 * Se o relógio estava correndo, fecha o trecho em `savedAt` e deixa pausado: o tempo em que o
 * app esteve fechado não conta, e o usuário decide quando retomar.
 */
export function pauseAtSave(s: ActiveSnapshot): ActiveSnapshot {
  return { ...s, watch: pause(s.watch, s.savedAt) };
}
