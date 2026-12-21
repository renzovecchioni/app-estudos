/**
 * Cronômetro puro: o decorrido sai da diferença de relógio (não da contagem de ticks),
 * então segue certo se o app ficar em segundo plano ou o JS atrasar.
 */
export type Stopwatch = {
  /** Instante do primeiro `start` (ms); `null` antes de iniciar. */
  startedAt: number | null;
  /** Instante em que o trecho atual começou; `null` se pausado ou parado. */
  runningSince: number | null;
  /** Soma dos trechos já encerrados (ms). */
  accumulatedMs: number;
};

export const initial = (): Stopwatch => ({ startedAt: null, runningSince: null, accumulatedMs: 0 });

export function start(s: Stopwatch, nowMs: number): Stopwatch {
  if (s.startedAt !== null) return s;
  return { startedAt: nowMs, runningSince: nowMs, accumulatedMs: 0 };
}

export function pause(s: Stopwatch, nowMs: number): Stopwatch {
  if (s.runningSince === null) return s;
  return { ...s, runningSince: null, accumulatedMs: s.accumulatedMs + (nowMs - s.runningSince) };
}

export function resume(s: Stopwatch, nowMs: number): Stopwatch {
  if (s.startedAt === null || s.runningSince !== null) return s;
  return { ...s, runningSince: nowMs };
}

export function elapsedSeconds(s: Stopwatch, nowMs: number): number {
  const running = s.runningSince === null ? 0 : nowMs - s.runningSince;
  return Math.max(0, Math.floor((s.accumulatedMs + running) / 1000));
}

/** UUID v4 para idempotência no servidor; `crypto.randomUUID` quando a plataforma tem. */
export function newClientId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (ch) => {
    const r = Math.floor(Math.random() * 16);
    return (ch === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}
