import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { AppState } from "react-native";

import { ApiError, api } from "@/api/client";
import TabsLayout from "@/app/(tabs)/_layout";

import { enqueue, loadPending } from "@/lib/pendingSessions";

import { renderScreen } from "./helpers/render";

const mockTabs: string[] = [];
jest.mock("expo-router", () => {
  const { Text } = require("react-native");
  const Tabs = ({ children }: { children: unknown }) => <>{children}</>;
  Tabs.Screen = ({ options }: { options: { title: string } }) => {
    mockTabs.push(options.title);
    return null;
  };
  return { Tabs, Redirect: ({ href }: { href: string }) => <Text>{`redirect:${href}`}</Text> };
});
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/lib/reminders", () => ({ remindersSupported: false, syncReminder: jest.fn() }));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;

beforeEach(() => {
  apiMock.mockReset();
  mockTabs.length = 0;
});

test("sem matrícula o usuário é levado ao onboarding", async () => {
  apiMock.mockResolvedValue([]);
  await renderScreen(<TabsLayout />);
  expect(await screen.findByText("redirect:/onboarding")).toBeTruthy();
});

test("com matrícula registra as cinco abas na ordem Rede, Comunidades, Aprender, IA, Você", async () => {
  apiMock.mockResolvedValue([{ subject_id: "s1", daily_minutes: 20 }]);
  await renderScreen(<TabsLayout />);
  await screen.findByText("Você", {}, { timeout: 100 }).catch(() => undefined);
  await new Promise((r) => setTimeout(r, 50));
  expect([...new Set(mockTabs)]).toEqual(["Rede", "Comunidades", "Aprender", "IA", "Você"]);
});

test("falha ao carregar as matrículas oferece tentar de novo", async () => {
  apiMock.mockRejectedValueOnce(new ApiError(0, "Sem conexão", true));
  await renderScreen(<TabsLayout />);
  const retry = await screen.findByLabelText("Tentar de novo");
  apiMock.mockResolvedValue([]);
  await fireEvent.press(retry);
  expect(await screen.findByText("redirect:/onboarding")).toBeTruthy();
});

test("releitura que falha com matrículas já lidas mantém as abas montadas", async () => {
  apiMock.mockResolvedValue([{ subject_id: "s1", daily_minutes: 20 }]);
  const { client } = await renderScreen(<TabsLayout />);
  await waitFor(() => expect(mockTabs).toContain("IA"));
  apiMock.mockRejectedValue(new ApiError(500, "Erro 500"));
  mockTabs.length = 0;
  await act(async () => void (await client.refetchQueries({ queryKey: ["enrollments"] })));
  await waitFor(() => expect(client.getQueryState(["enrollments"])?.status).toBe("error"));
  await act(async () => {});
  expect(screen.queryByLabelText("Tentar de novo")).toBeNull();
});

const pendingBody = (n: number) => ({
  client_id: `00000000-0000-4000-8000-00000000000${n}`,
  subject_id: "s1",
  started_at: "2026-12-21T10:00:00.000Z",
  ended_at: "2026-12-21T10:30:00.000Z",
  studied_seconds: 1800,
  method: "free" as const,
  interruptions: 0,
});

describe("sessões pendentes", () => {
  let handlers: ((s: string) => void)[];
  beforeEach(async () => {
    await AsyncStorage.clear();
    handlers = [];
    jest.spyOn(AppState, "addEventListener").mockImplementation(((_: string, h: (s: string) => void) => {
      handlers.push(h);
      return { remove: jest.fn() };
    }) as never);
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/enrollments") return [{ subject_id: "s1", daily_minutes: 20 }];
      if (path === "/study-sessions") return {};
      throw new Error(`rota inesperada ${path}`);
    });
  });
  afterEach(() => jest.restoreAllMocks());

  const sessionPosts = () => apiMock.mock.calls.filter(([p]) => p === "/study-sessions");

  test("ao abrir envia a fila guardada e a esvazia", async () => {
    await enqueue(pendingBody(1));
    await renderScreen(<TabsLayout />);
    await waitFor(() => expect(sessionPosts()).toHaveLength(1));
    expect(sessionPosts()[0][1].body.client_id).toBe(pendingBody(1).client_id);
    await waitFor(async () => expect(await loadPending()).toEqual([]));
  });

  test("ao voltar ao primeiro plano tenta de novo o que ficou", async () => {
    await renderScreen(<TabsLayout />);
    await waitFor(() => expect(handlers.length).toBeGreaterThan(0));
    await enqueue(pendingBody(2));
    await act(async () => handlers.forEach((h) => h("active")));
    await waitFor(() => expect(sessionPosts()).toHaveLength(1));
  });

  test("sem fila não chama a API de sessões", async () => {
    await renderScreen(<TabsLayout />);
    await waitFor(() => expect(handlers.length).toBeGreaterThan(0));
    expect(sessionPosts()).toHaveLength(0);
  });
});
