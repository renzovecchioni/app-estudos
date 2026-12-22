import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, fireEvent, screen } from "@testing-library/react-native";

import { ApiError, api } from "@/api/client";
import EstudarScreen from "@/app/(tabs)/aprender/[subjectId]/estudar";

import { renderScreen, router } from "./helpers/render";

const mockParams = { subjectId: "s-fis" };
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

const apiMock = api as jest.Mock;

function posts() {
  return apiMock.mock.calls.filter(([p, i]) => p === "/study-sessions" && i?.method === "POST");
}

async function elapse(ms: number) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(async () => {
  await AsyncStorage.clear(); // sem snapshot de outro teste
  jest.useFakeTimers();
  apiMock.mockReset();
  router.back.mockReset();
  router.replace.mockReset();
  apiMock.mockImplementation(async (path: string, init?: { body?: unknown }) => {
    if (path === "/study-sessions") return { id: "x", ...(init?.body as object) };
    throw new Error(`rota inesperada ${path}`);
  });
});
afterEach(() => jest.useRealTimers());

test("mostra o cronômetro zerado e só o botão Iniciar", async () => {
  await renderScreen(<EstudarScreen />);
  expect(screen.getByText("00:00")).toBeTruthy();
  expect(screen.getByLabelText("Iniciar")).toBeTruthy();
  expect(screen.queryByLabelText("Encerrar e salvar")).toBeNull();
});

test("conta o tempo, pausa sem contar e retoma", async () => {
  await renderScreen(<EstudarScreen />);
  await fireEvent.press(screen.getByLabelText("Iniciar"));
  await elapse(10_000);
  expect(screen.getByText("00:10")).toBeTruthy();
  await fireEvent.press(screen.getByLabelText("Pausar"));
  await elapse(30_000);
  expect(screen.getByText("00:10")).toBeTruthy();
  await fireEvent.press(screen.getByLabelText("Retomar"));
  await elapse(5_000);
  expect(screen.getByText("00:15")).toBeTruthy();
});

test("encerrar com 61 s salva a sessão na matéria da rota", async () => {
  await renderScreen(<EstudarScreen />);
  await fireEvent.press(screen.getByLabelText("Iniciar"));
  await elapse(61_000);
  await fireEvent.press(screen.getByLabelText("Encerrar e salvar"));
  await act(async () => {});
  expect(posts()).toHaveLength(1);
  const body = posts()[0][1].body;
  expect(body.studied_seconds).toBe(61);
  expect(body.subject_id).toBe("s-fis");
  expect(new Date(body.started_at).getTime()).toBeLessThanOrEqual(new Date(body.ended_at).getTime());
  expect(body.client_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(router.back).toHaveBeenCalled();
});

test("menos de 60 s não chama a API e oferece descartar", async () => {
  await renderScreen(<EstudarScreen />);
  await fireEvent.press(screen.getByLabelText("Iniciar"));
  await elapse(59_000);
  await fireEvent.press(screen.getByLabelText("Encerrar e salvar"));
  expect(screen.getByText("Sessões com menos de 1 minuto não são salvas.")).toBeTruthy();
  expect(posts()).toHaveLength(0);
  await fireEvent.press(screen.getByLabelText("Descartar"));
  expect(posts()).toHaveLength(0);
  expect(router.back).toHaveBeenCalled();
});

test("falha ao salvar mantém o estado e reenvia o mesmo client_id", async () => {
  apiMock.mockRejectedValueOnce(new ApiError(0, "Sem conexão", true));
  await renderScreen(<EstudarScreen />);
  await fireEvent.press(screen.getByLabelText("Iniciar"));
  await elapse(90_000);
  await fireEvent.press(screen.getByLabelText("Encerrar e salvar"));
  await act(async () => {});
  expect(screen.getByText("Não foi possível salvar. Tente de novo.")).toBeTruthy();
  expect(router.back).not.toHaveBeenCalled();
  expect(screen.getByText("01:30")).toBeTruthy();
  await elapse(20_000); // o relógio não segue correndo depois de encerrar
  expect(screen.getByText("01:30")).toBeTruthy();
  await fireEvent.press(screen.getByLabelText("Encerrar e salvar"));
  await act(async () => {});
  expect(posts()).toHaveLength(2);
  expect(posts()[1][1].body.client_id).toBe(posts()[0][1].body.client_id);
  expect(posts()[1][1].body.studied_seconds).toBe(posts()[0][1].body.studied_seconds);
  expect(router.back).toHaveBeenCalled();
});

test("mais de 12 h não chama a API e oferece descartar", async () => {
  await renderScreen(<EstudarScreen />);
  await fireEvent.press(screen.getByLabelText("Iniciar"));
  jest.setSystemTime(Date.now() + 13 * 3600 * 1000); // cronometro esquecido ligado
  await fireEvent.press(screen.getByLabelText("Encerrar e salvar"));
  await act(async () => {});
  expect(posts()).toHaveLength(0);
  expect(screen.getByText(/acima de 12 horas/)).toBeTruthy();
  await fireEvent.press(screen.getByLabelText("Descartar"));
  expect(router.back).toHaveBeenCalled();
});

test("recusa definitiva do servidor (422) oferece descartar em vez de repetir", async () => {
  apiMock.mockRejectedValueOnce(new ApiError(422, "Sessao invalida"));
  await renderScreen(<EstudarScreen />);
  await fireEvent.press(screen.getByLabelText("Iniciar"));
  await elapse(90_000);
  await fireEvent.press(screen.getByLabelText("Encerrar e salvar"));
  await act(async () => {});
  expect(screen.getByText(/recusada/)).toBeTruthy();
  expect(screen.queryByLabelText("Encerrar e salvar")).toBeNull();
  await fireEvent.press(screen.getByLabelText("Descartar"));
  expect(router.back).toHaveBeenCalled();
  expect(posts()).toHaveLength(1);
});

test("no tema escuro a tela renderiza", async () => {
  await renderScreen(<EstudarScreen />, { scheme: "dark" });
  expect(screen.getByText("00:00")).toBeTruthy();
});
