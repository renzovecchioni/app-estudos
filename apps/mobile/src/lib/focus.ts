export type FocusMethod = "free" | "pomodoro" | "custom";
export type FocusConfig = { method: FocusMethod; plannedSeconds: number | null; goal: string };
export type FocusProgress = {
  phase: "focus" | "break" | "done";
  /** Só o tempo de foco conta; a pausa do pomodoro fica de fora. */
  studiedSeconds: number;
  /** Segundos que faltam na fase atual (nulo no modo livre). */
  remainingSeconds: number | null;
  cycle: number;
};

export const POMODORO_FOCUS = 1500; // 25 min
export const POMODORO_BREAK = 300; // 5 min
export const CUSTOM_MIN_MINUTES = 5;
export const CUSTOM_MAX_MINUTES = 240;

const CYCLE = POMODORO_FOCUS + POMODORO_BREAK;

/** `elapsedSeconds` é o tempo com o relógio correndo (a pausa do usuário já está fora). */
export function focusProgress(config: FocusConfig, elapsedSeconds: number): FocusProgress {
  const elapsed = Math.max(0, Math.floor(elapsedSeconds));

  if (config.method === "pomodoro") {
    const cycles = Math.floor(elapsed / CYCLE);
    const rest = elapsed % CYCLE;
    const inFocus = rest < POMODORO_FOCUS;
    return {
      phase: inFocus ? "focus" : "break",
      studiedSeconds: cycles * POMODORO_FOCUS + Math.min(rest, POMODORO_FOCUS),
      remainingSeconds: inFocus ? POMODORO_FOCUS - rest : CYCLE - rest,
      cycle: cycles + 1,
    };
  }

  if (config.method === "custom" && config.plannedSeconds !== null) {
    const planned = config.plannedSeconds;
    const studied = Math.min(elapsed, planned);
    return {
      phase: elapsed >= planned ? "done" : "focus",
      studiedSeconds: studied,
      remainingSeconds: planned - studied,
      cycle: 1,
    };
  }

  return { phase: "focus", studiedSeconds: elapsed, remainingSeconds: null, cycle: 1 };
}

/** Minutos inteiros de 5 a 240; qualquer outra coisa é `null`. */
export function validateCustomMinutes(text: string): number | null {
  const clean = text.trim();
  if (!/^\d+$/.test(clean)) return null;
  const minutes = Number(clean);
  return minutes >= CUSTOM_MIN_MINUTES && minutes <= CUSTOM_MAX_MINUTES ? minutes : null;
}
