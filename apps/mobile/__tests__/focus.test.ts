import {
  CUSTOM_MAX_MINUTES,
  CUSTOM_MIN_MINUTES,
  POMODORO_BREAK,
  POMODORO_FOCUS,
  focusProgress,
  validateCustomMinutes,
  type FocusConfig,
} from "@/lib/focus";

const free: FocusConfig = { method: "free", plannedSeconds: null, goal: "" };
const custom = (minutes: number): FocusConfig => ({ method: "custom", plannedSeconds: minutes * 60, goal: "" });
const pomodoro: FocusConfig = { method: "pomodoro", plannedSeconds: null, goal: "" };

test("constantes documentadas", () => {
  expect([POMODORO_FOCUS, POMODORO_BREAK, CUSTOM_MIN_MINUTES, CUSTOM_MAX_MINUTES]).toEqual([1500, 300, 5, 240]);
});

describe("livre", () => {
  test("não tem fim: o estudado acompanha o relógio", () => {
    expect(focusProgress(free, 0)).toEqual({ phase: "focus", studiedSeconds: 0, remainingSeconds: null, cycle: 1 });
    expect(focusProgress(free, 99999)).toEqual({ phase: "focus", studiedSeconds: 99999, remainingSeconds: null, cycle: 1 });
  });
});

describe("personalizado de 25 min", () => {
  test("aos 600 s restam 900", () => {
    expect(focusProgress(custom(25), 600)).toEqual({ phase: "focus", studiedSeconds: 600, remainingSeconds: 900, cycle: 1 });
  });

  test("aos 1500 s está concluído e depois disso o estudado não passa do planejado", () => {
    expect(focusProgress(custom(25), 1500)).toEqual({ phase: "done", studiedSeconds: 1500, remainingSeconds: 0, cycle: 1 });
    expect(focusProgress(custom(25), 2000)).toEqual({ phase: "done", studiedSeconds: 1500, remainingSeconds: 0, cycle: 1 });
  });

  test("1 s antes do fim ainda está em foco", () => {
    expect(focusProgress(custom(25), 1499)).toMatchObject({ phase: "focus", remainingSeconds: 1 });
  });

  test("sem duração planejada se comporta como livre", () => {
    expect(focusProgress({ method: "custom", plannedSeconds: null, goal: "" }, 300)).toMatchObject({
      phase: "focus",
      remainingSeconds: null,
    });
  });
});

describe("pomodoro", () => {
  test("começa em foco com 25 min restantes", () => {
    expect(focusProgress(pomodoro, 0)).toEqual({ phase: "focus", studiedSeconds: 0, remainingSeconds: 1500, cycle: 1 });
  });

  test("1499 s ainda é foco", () => {
    expect(focusProgress(pomodoro, 1499)).toEqual({ phase: "focus", studiedSeconds: 1499, remainingSeconds: 1, cycle: 1 });
  });

  test("1500 s entra na pausa de 5 min e o estudado fica em 1500", () => {
    expect(focusProgress(pomodoro, 1500)).toEqual({ phase: "break", studiedSeconds: 1500, remainingSeconds: 300, cycle: 1 });
    expect(focusProgress(pomodoro, 1799)).toEqual({ phase: "break", studiedSeconds: 1500, remainingSeconds: 1, cycle: 1 });
  });

  test("1800 s volta ao foco no ciclo 2 e 2000 s soma 200 s ao que já valia", () => {
    expect(focusProgress(pomodoro, 1800)).toEqual({ phase: "focus", studiedSeconds: 1500, remainingSeconds: 1500, cycle: 2 });
    expect(focusProgress(pomodoro, 2000)).toMatchObject({ studiedSeconds: 1700, cycle: 2 });
  });

  test("três ciclos completos valem 3 x 1500 s", () => {
    expect(focusProgress(pomodoro, 3 * 1800)).toMatchObject({ studiedSeconds: 4500, cycle: 4, phase: "focus" });
  });
});

test("o estudado nunca diminui com o passar do tempo", () => {
  for (const config of [free, custom(25), pomodoro]) {
    let last = 0;
    for (let t = 0; t <= 8000; t++) {
      const { studiedSeconds } = focusProgress(config, t);
      expect(studiedSeconds).toBeGreaterThanOrEqual(last);
      last = studiedSeconds;
    }
  }
});

test("tempo negativo é tratado como zero", () => {
  expect(focusProgress(pomodoro, -5)).toMatchObject({ studiedSeconds: 0, phase: "focus" });
});

describe("validateCustomMinutes", () => {
  test.each(["4", "241", "abc", "25.5", "", "  ", "-10", "1e2", "0"])("%p é inválido", (text) => {
    expect(validateCustomMinutes(text)).toBeNull();
  });
  test.each([
    ["5", 5],
    ["240", 240],
    ["25", 25],
    [" 30 ", 30],
  ])("%p vale %p", (text, value) => {
    expect(validateCustomMinutes(text)).toBe(value);
  });
});
