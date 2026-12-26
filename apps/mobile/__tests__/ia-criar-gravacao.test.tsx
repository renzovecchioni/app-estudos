import { fireEvent, screen, waitFor } from "@testing-library/react-native";

import { ApiError, api } from "@/api/client";
import type { GenerationIn } from "@/api/types";
import CreateScreen from "@/app/(tabs)/ia/criar/index";

import { consent, me as makeMe, recording, usage as makeUsage } from "./helpers/ai";
import { renderScreen } from "./helpers/render";

const mockRouter = { replace: jest.fn(), push: jest.fn(), back: jest.fn(), dismissTo: jest.fn(), canGoBack: jest.fn(() => true) };
let mockParams: { recording_id?: string } = {};
jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void | (() => void)) => require("./helpers/render").useFocusEffect(effect),
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;
let creates: GenerationIn[];
let gone: boolean;

const card = (subject_id: string, name: string) => ({
  subject_id, name, is_catalog: true, exam_date: null, daily_minutes: 20, topic_count: 3,
  studied_seconds: 0, answered: 0, correct: 0, accuracy: null, progress: null,
});

beforeEach(() => {
  apiMock.mockReset();
  Object.values(mockRouter).forEach((fn) => fn.mockClear());
  creates = [];
  gone = false;
  mockParams = { recording_id: "r7" };
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? "GET";
    if (path === "/me") return makeMe();
    if (path === "/ai/usage") return makeUsage();
    if (path === "/ai/consent") return consent();
    if (path === "/learn/subjects") return [card("s1", "Probabilidade"), card("s2", "Física")];
    if (path.startsWith("/ai/generations?") || path === "/ai/generations") {
      if (method === "POST") {
        creates.push(init!.body as GenerationIn);
        return { id: "g9", status: "queued" };
      }
      return { items: [], next_cursor: null };
    }
    if (path === "/recordings/r7") {
      if (gone) throw new ApiError(404, "Gravação não encontrada");
      return recording({ id: "r7", subject_id: "s2", title: "Aula de física", status: "ready", duration_ms: 60_000 });
    }
    throw new Error(`rota inesperada ${method} ${path}`);
  });
});

const press = async (name: string | RegExp) => await fireEvent.press(await screen.findByRole("button", { name }));

describe("criar material a partir de uma aula gravada", () => {
  test("com recording_id a aula já vem como fonte e a matéria dela escolhida", async () => {
    await renderScreen(<CreateScreen />);
    expect(await screen.findByText("Usa a transcrição da aula “Aula de física”.")).toBeTruthy();
    // A matéria da gravação vem escolhida (a fonte só vale nela).
    await waitFor(() => expect(screen.getByRole("button", { name: "Matéria Física" }).props.accessibilityState.selected).toBe(true));
    expect(screen.getByRole("button", { name: "Aula gravada" }).props.accessibilityState.selected).toBe(true);

    await press("Resumo");
    await press("Criar material");
    await waitFor(() => expect(creates).toHaveLength(1));
    expect(creates[0]).toEqual({ kind: "summary", subject_id: "s2", recording_id: "r7" });
    expect(mockRouter.push).toHaveBeenCalledWith("/ia/criar/g9");
  });

  test("sem recording_id não existe a fonte aula gravada", async () => {
    mockParams = {};
    await renderScreen(<CreateScreen />);
    await press("Matéria Física");
    expect(screen.queryByRole("button", { name: "Aula gravada" })).toBeNull();
    expect(screen.getByRole("button", { name: "Assunto" })).toBeTruthy();
  });

  test("gravação que não existe mais avisa em vez de esconder o motivo", async () => {
    gone = true;
    await renderScreen(<CreateScreen />);
    expect(await screen.findByText("Esta gravação não está mais disponível. Escolha outra fonte.")).toBeTruthy();
  });
});
