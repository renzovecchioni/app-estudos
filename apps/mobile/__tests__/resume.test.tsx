import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { Text } from "react-native";

import { ApiError, api } from "@/api/client";
import { useSession } from "@/api/session";
import type { SubjectCard } from "@/api/types";
import EstudarScreen from "@/app/(tabs)/aprender/[subjectId]/estudar";
import AprenderScreen from "@/app/(tabs)/aprender/index";
import { clearActive, loadActive, saveActive, type ActiveSnapshot } from "@/lib/activeSession";
import { cancelReminder } from "@/lib/reminders";
import { enqueue, loadPending } from "@/lib/pendingSessions";

import { renderScreen, router } from "./helpers/render";

let mockParams: Record<string, string> = {};
jest.mock("expo-router", () => ({
  useRouter: () => require("./helpers/render").router,
  useLocalSearchParams: () => mockParams,
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));
jest.mock("@/lib/reminders", () => ({ setFocusActive: jest.fn(), cancelReminder: jest.fn(async () => {}) }));
jest.mock("expo-keep-awake", () => ({
  activateKeepAwakeAsync: jest.fn(async () => {}),
  deactivateKeepAwake: jest.fn(async () => {}),
}));

const apiMock = api as jest.Mock;

const card: SubjectCard = {
  subject_id: "s-fis",
  name: "Física",
  is_catalog: true,
  exam_date: null,
  daily_minutes: 20,
  topic_count: 2,
  studied_seconds: 0,
  answered: 0,
  correct: 0,
  accuracy: null,
  progress: null,
};

const CLIENT_ID = "22222222-2222-4222-8222-222222222222";
const snapshot = (over: Partial<ActiveSnapshot> = {}): ActiveSnapshot => ({
  subjectId: "s-fis",
  config: { method: "free", plannedSeconds: null, goal: "" },
  watch: { startedAt: 1_000, runningSince: null, accumulatedMs: 125_000 },
  clientId: CLIENT_ID,
  interruptions: 0,
  savedAt: 200_000,
  ...over,
});

const posts = () => apiMock.mock.calls.filter(([p, i]) => p === "/study-sessions" && i?.method === "POST");
const press = (label: string) => fireEvent.press(screen.getByLabelText(label));
async function elapse(ms: number) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  mockParams = { subjectId: "s-fis" };
  apiMock.mockImplementation(async (path: string, init?: { body?: unknown }) => {
    if (path === "/learn/subjects") return [card];
    if (path === "/study-sessions") return { id: "x", ...(init?.body as object) };
    throw new Error(`rota inesperada ${path}`);
  });
});

describe("tela de estudo", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test("grava o snapshot enquanto corre e o apaga depois de salvar", async () => {
    await renderScreen(<EstudarScreen />);
    await press("Iniciar");
    await elapse(16_000);
    const saved = await loadActive();
    expect(saved).toMatchObject({ subjectId: "s-fis", config: { method: "free" } });
    expect(saved?.clientId).toMatch(/^[0-9a-f-]{36}$/);
    await elapse(50_000);
    await press("Encerrar e salvar");
    await act(async () => {});
    expect(posts()).toHaveLength(1);
    expect(await loadActive()).toBeNull();
  });

  test("falha de rede oferece Salvar depois: enfileira, limpa o snapshot e volta", async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/study-sessions") throw new ApiError(0, "Sem conexão", true);
      throw new Error(`rota inesperada ${path}`);
    });
    await renderScreen(<EstudarScreen />);
    await press("Iniciar");
    await elapse(90_000);
    await press("Encerrar e salvar");
    await act(async () => {});
    expect(screen.getByText("Não foi possível salvar. Tente de novo.")).toBeTruthy();
    await press("Salvar depois");
    await act(async () => {});
    const pending = await loadPending();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ subject_id: "s-fis", studied_seconds: 90, method: "free" });
    expect(await loadActive()).toBeNull();
    expect(router.back).toHaveBeenCalled();
  });

  test("com resume=1 restaura o tempo acumulado pausado e mantém o client_id", async () => {
    mockParams = { subjectId: "s-fis", resume: "1" };
    await saveActive(snapshot());
    await renderScreen(<EstudarScreen />);
    expect(await screen.findByText("02:05")).toBeTruthy();
    await elapse(10_000);
    expect(screen.getByText("02:05")).toBeTruthy(); // pausado: não corre sozinho
    await press("Retomar");
    await elapse(5_000);
    expect(screen.getByText("02:10")).toBeTruthy();
    await press("Encerrar e salvar");
    await act(async () => {});
    expect(posts()[0][1].body).toMatchObject({ client_id: CLIENT_ID, studied_seconds: 130 });
  });

  test("snapshot de outra matéria é ignorado", async () => {
    mockParams = { subjectId: "s-mat", resume: "1" };
    await saveActive(snapshot());
    await renderScreen(<EstudarScreen />);
    expect(await screen.findByLabelText("Iniciar")).toBeTruthy();
    expect(screen.getByText("00:00")).toBeTruthy();
  });

  test("não inicia quando já existe outra sessão aberta (outro client_id)", async () => {
    await saveActive(snapshot({ clientId: "44444444-4444-4444-8444-444444444444" }));
    await renderScreen(<EstudarScreen />);
    await press("Iniciar");
    await act(async () => {});
    expect(screen.getByText("Você tem outra sessão aberta. Retome ou descarte pela aba Aprender.")).toBeTruthy();
    expect(screen.queryByLabelText("Pausar")).toBeNull();
    expect((await loadActive())?.clientId).toBe("44444444-4444-4444-8444-444444444444");
  });

  test("se a sessão foi descartada em outro lugar, esta tela para de regravar o snapshot", async () => {
    await renderScreen(<EstudarScreen />);
    await press("Iniciar");
    await elapse(16_000);
    expect(await loadActive()).not.toBeNull();
    await clearActive(); // descartada pelo banner ou pela tela de foco
    await elapse(31_000);
    expect(await loadActive()).toBeNull();
  });

  test("avisa que dá para retomar se o app fechar", async () => {
    await renderScreen(<EstudarScreen />);
    expect(screen.getByText("Se o app fechar, você poderá retomar de onde parou.")).toBeTruthy();
  });
});

describe("banner na aba Aprender", () => {
  test("mostra matéria e minutos; o relógio parado em savedAt é o que conta", async () => {
    // correndo desde 80 s antes de salvar, com 100 s antes: 180 s = 3 min
    await saveActive(
      snapshot({ watch: { startedAt: 1_000, runningSince: 120_000, accumulatedMs: 100_000 }, savedAt: 200_000 }),
    );
    await renderScreen(<AprenderScreen />);
    expect(await screen.findByText("Sessão em andamento · Física · 3 min")).toBeTruthy();
  });

  test("sem snapshot não há banner", async () => {
    await renderScreen(<AprenderScreen />);
    await screen.findByText("Física");
    expect(screen.queryByText(/Sessão em andamento/)).toBeNull();
  });

  test("Retomar abre o cronômetro com resume=1", async () => {
    await saveActive(snapshot());
    await renderScreen(<AprenderScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Retomar" }));
    expect(router.push).toHaveBeenCalledWith({
      pathname: "/aprender/[subjectId]/estudar",
      params: { subjectId: "s-fis", resume: "1" },
    });
  });

  test("Descartar pede confirmação; Cancelar mantém e confirmar apaga", async () => {
    await saveActive(snapshot());
    await renderScreen(<AprenderScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Descartar" }));
    expect(screen.getByText("Descartar a sessão? O tempo não será salvo.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Cancelar" }));
    expect(await loadActive()).not.toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Descartar" }));
    await fireEvent.press(screen.getByRole("button", { name: "Descartar sessão" }));
    await act(async () => {});
    expect(await loadActive()).toBeNull();
    expect(screen.queryByText(/Sessão em andamento/)).toBeNull();
  });
});

describe("troca de conta", () => {
  function Probe({ tokens }: { tokens: { access: string; refresh: string } }) {
    const { signIn, signOut } = useSession();
    return (
      <>
        <Text onPress={() => signOut()}>sair</Text>
        <Text onPress={() => signIn(tokens)}>entrar</Text>
      </>
    );
  }
  const tokens = { access: "a", refresh: "r" };
  const seed = async () => {
    await saveActive(snapshot());
    await enqueue({
      client_id: CLIENT_ID,
      subject_id: "s-fis",
      started_at: "2026-12-21T10:00:00.000Z",
      ended_at: "2026-12-21T10:30:00.000Z",
      studied_seconds: 1800,
      method: "free",
      interruptions: 0,
    });
  };

  test.each([["sair"], ["entrar"]])("%s apaga a sessão em andamento e a fila", async (button) => {
    await seed();
    await renderScreen(<Probe tokens={tokens} />);
    await fireEvent.press(screen.getByText(button));
    await act(async () => {});
    expect(await loadActive()).toBeNull();
    expect(await loadPending()).toEqual([]);
  });

  test.each([["sair"], ["entrar"]])("%s cancela o lembrete diário agendado da conta anterior", async (button) => {
    await renderScreen(<Probe tokens={tokens} />);
    await fireEvent.press(screen.getByText(button));
    await act(async () => {});
    expect(cancelReminder).toHaveBeenCalled();
  });
});
