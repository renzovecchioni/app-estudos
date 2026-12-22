import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { AppState, Vibration } from "react-native";

import { api } from "@/api/client";
import EstudarScreen from "@/app/(tabs)/aprender/[subjectId]/estudar";
import { setFocusActive } from "@/lib/reminders";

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
jest.mock("@/lib/reminders", () => ({ setFocusActive: jest.fn() }));
jest.mock("expo-keep-awake", () => ({
  activateKeepAwakeAsync: jest.fn(async () => {}),
  deactivateKeepAwake: jest.fn(async () => {}),
}));

import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";

const apiMock = api as jest.Mock;
const focusMock = setFocusActive as jest.Mock;
let appStateHandlers: ((s: string) => void)[];

const posts = () => apiMock.mock.calls.filter(([p, i]) => p === "/study-sessions" && i?.method === "POST");
const body = () => posts()[0][1].body;

async function elapse(ms: number) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}
/** Salta o relógio em vez de simular milhares de ticks, e deixa um tick correr. */
async function jump(ms: number) {
  jest.setSystemTime(Date.now() + ms);
  await elapse(600);
}
async function appState(...states: string[]) {
  for (const s of states) await act(async () => appStateHandlers.forEach((h) => h(s)));
}
const press = (label: string) => fireEvent.press(screen.getByLabelText(label));

beforeEach(async () => {
  await AsyncStorage.clear(); // sem snapshot de outro teste
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockParams = { subjectId: "s-fis" };
  appStateHandlers = [];
  jest.spyOn(AppState, "addEventListener").mockImplementation(((_: string, h: (s: string) => void) => {
    appStateHandlers.push(h);
    return { remove: jest.fn() };
  }) as never);
  jest.spyOn(Vibration, "vibrate").mockImplementation(() => {});
  apiMock.mockImplementation(async (path: string, init?: { body?: unknown }) => {
    if (path === "/study-sessions") return { id: "x", ...(init?.body as object) };
    throw new Error(`rota inesperada ${path}`);
  });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test("no modo livre o corpo leva method free, zero interrupções e nada de meta nem planejado", async () => {
  await renderScreen(<EstudarScreen />);
  await press("Iniciar");
  await elapse(61_000);
  await press("Encerrar e salvar");
  await act(async () => {});
  expect(body()).toMatchObject({ method: "free", interruptions: 0, studied_seconds: 61 });
  expect(body().goal).toBeUndefined();
  expect("planned_seconds" in body()).toBe(false);
});

test("personalizado de 5 min: regressivo, conclui aos 300 s, congela e salva 300", async () => {
  mockParams = { subjectId: "s-fis", method: "custom", minutes: "5" };
  await renderScreen(<EstudarScreen />);
  await press("Iniciar");
  await elapse(60_000);
  expect(screen.getByText("04:00")).toBeTruthy();
  await elapse(240_000);
  expect(screen.getByText("Concluído")).toBeTruthy();
  expect(screen.getByText("00:00")).toBeTruthy();
  await elapse(30_000);
  expect(screen.getByText("00:00")).toBeTruthy();
  expect(Vibration.vibrate).toHaveBeenCalledWith(200);
  await press("Salvar sessão");
  await act(async () => {});
  expect(body()).toMatchObject({ method: "custom", planned_seconds: 300, studied_seconds: 300 });
  expect(router.back).toHaveBeenCalled();
});

test("pomodoro: aos 1500 s é pausa, e a pausa não entra nas horas salvas", async () => {
  mockParams = { subjectId: "s-fis", method: "pomodoro" };
  await renderScreen(<EstudarScreen />);
  await press("Iniciar");
  expect(screen.getByText("Foco · ciclo 1")).toBeTruthy();
  expect(screen.getByText("25:00")).toBeTruthy();
  await jump(1_500_000);
  expect(screen.getByText("Pausa")).toBeTruthy();
  expect(Vibration.vibrate).toHaveBeenCalledTimes(1);
  await jump(200_000);
  await press("Encerrar");
  expect(screen.getByText("Encerrar agora? Você estudou 25 min.")).toBeTruthy();
  await press("Salvar e encerrar");
  await act(async () => {});
  expect(body()).toMatchObject({ method: "pomodoro", studied_seconds: 1500 });
  expect("planned_seconds" in body()).toBe(false);
});

test("pomodoro: Continuar na confirmação não chama a API e o relógio segue", async () => {
  mockParams = { subjectId: "s-fis", method: "pomodoro" };
  await renderScreen(<EstudarScreen />);
  await press("Iniciar");
  await elapse(10_000);
  await press("Encerrar");
  await press("Continuar");
  expect(posts()).toHaveLength(0);
  expect(screen.queryByText(/Encerrar agora/)).toBeNull();
  await elapse(5_000);
  expect(screen.getByText("24:45")).toBeTruthy();
});

test("sair do app durante o foco conta interrupção; pausa do pomodoro e pausa do usuário não contam", async () => {
  await renderScreen(<EstudarScreen />);
  await press("Iniciar");
  await appState("background", "active", "background", "active");
  await press("Pausar");
  await appState("background", "active"); // cronômetro parado: não conta
  await press("Retomar");
  await elapse(61_000);
  await press("Encerrar e salvar");
  await act(async () => {});
  expect(body().interruptions).toBe(2);
});

test("trocar de app na pausa do pomodoro não conta", async () => {
  mockParams = { subjectId: "s-fis", method: "pomodoro" };
  await renderScreen(<EstudarScreen />);
  await press("Iniciar");
  await jump(1_560_000); // 26 min: em pausa
  await appState("background", "active");
  await press("Encerrar");
  await press("Salvar e encerrar");
  await act(async () => {});
  expect(body().interruptions).toBe(0);
});

test("tela ligada e silêncio das notificações só enquanto a sessão corre", async () => {
  await renderScreen(<EstudarScreen />);
  expect(activateKeepAwakeAsync).not.toHaveBeenCalled();
  expect(focusMock).not.toHaveBeenCalledWith(true);
  await press("Iniciar");
  expect(activateKeepAwakeAsync).toHaveBeenCalled();
  expect(focusMock).toHaveBeenLastCalledWith(true);
  await press("Pausar");
  expect(deactivateKeepAwake).toHaveBeenCalled();
  expect(focusMock).toHaveBeenLastCalledWith(true); // pausar não encerra a sessão
  await press("Retomar");
  await elapse(61_000);
  await press("Encerrar e salvar");
  await act(async () => {});
  expect(focusMock).toHaveBeenLastCalledWith(false);
});

test("sair da tela libera o modo foco", async () => {
  const view = await renderScreen(<EstudarScreen />);
  await press("Iniciar");
  await view.unmount();
  expect(focusMock).toHaveBeenLastCalledWith(false);
});

test("mostra a meta digitada e a envia; avisa que não bloqueia outros aplicativos", async () => {
  mockParams = { subjectId: "s-fis", goal: "  Lista 3 " };
  await renderScreen(<EstudarScreen />);
  expect(screen.getByText("Meta: Lista 3")).toBeTruthy();
  expect(screen.getByText(/não bloqueia outros aplicativos/)).toBeTruthy();
  await press("Iniciar");
  await elapse(61_000);
  await press("Encerrar e salvar");
  await act(async () => {});
  expect(body().goal).toBe("Lista 3");
});

test("método inválido ou personalizado sem minutos válidos cai no modo livre", async () => {
  mockParams = { subjectId: "s-fis", method: "custom", minutes: "2" };
  await renderScreen(<EstudarScreen />);
  expect(screen.getByText("00:00")).toBeTruthy();
  await press("Iniciar");
  await elapse(61_000);
  await press("Encerrar e salvar");
  await act(async () => {});
  expect(body().method).toBe("free");
});
