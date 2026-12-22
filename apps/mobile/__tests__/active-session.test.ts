import AsyncStorage from "@react-native-async-storage/async-storage";

import { clearActive, loadActive, pauseAtSave, saveActive, type ActiveSnapshot } from "@/lib/activeSession";

const snap = (over: Partial<ActiveSnapshot> = {}): ActiveSnapshot => ({
  subjectId: "s-fis",
  config: { method: "pomodoro", plannedSeconds: null, goal: "Lista 3" },
  watch: { startedAt: 1_000, runningSince: 5_000, accumulatedMs: 2_000 },
  clientId: "11111111-1111-4111-8111-111111111111",
  interruptions: 2,
  savedAt: 9_000,
  ...over,
});

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe("pauseAtSave", () => {
  test("com o relógio correndo fecha o trecho em savedAt e deixa pausado", () => {
    const out = pauseAtSave(snap());
    expect(out.watch).toEqual({ startedAt: 1_000, runningSince: null, accumulatedMs: 6_000 });
    expect(out.interruptions).toBe(2);
    expect(out.config.goal).toBe("Lista 3");
  });

  test("já pausado não muda o acumulado", () => {
    const paused = snap({ watch: { startedAt: 1_000, runningSince: null, accumulatedMs: 4_000 } });
    expect(pauseAtSave(paused).watch).toEqual(paused.watch);
  });
});

describe("armazenamento", () => {
  test("salva, carrega e limpa", async () => {
    expect(await loadActive()).toBeNull();
    await saveActive(snap());
    expect(await loadActive()).toEqual(snap());
    await clearActive();
    expect(await loadActive()).toBeNull();
  });

  test("conteúdo corrompido ou de outra forma vira null em vez de quebrar", async () => {
    await AsyncStorage.setItem("estudos.activeSession.v1", "{nao e json");
    expect(await loadActive()).toBeNull();
    await AsyncStorage.setItem("estudos.activeSession.v1", JSON.stringify({ subjectId: 1 }));
    expect(await loadActive()).toBeNull();
  });
});
