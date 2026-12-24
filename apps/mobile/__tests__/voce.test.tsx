import { fireEvent, screen, waitFor } from "@testing-library/react-native";

import { api } from "@/api/client";
import VoceScreen from "@/app/(tabs)/voce/index";

import { renderScreen, router } from "./helpers/render";

jest.mock("expo-router", () => ({
  useRouter: () => require("./helpers/render").router,
  useFocusEffect: (effect: () => void) => require("./helpers/render").useFocusEffect(effect),
}));
const mockDelete = jest.fn(async () => {});
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => JSON.stringify({ access: "a", refresh: "r" }),
  setItemAsync: async () => {},
  deleteItemAsync: (...args: unknown[]) => mockDelete(...(args as [])),
}));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;

const stat = {
  topic_id: "t1",
  topic_name: "Probabilidade condicional",
  subject_id: "s1",
  subject_name: "Matemática",
  attempts: 4,
  correct: 3,
  correct_without_hint: 3,
  accuracy: 0.75,
};

const todayData = {
  subject_id: "s1",
  exam_date: "2026-12-25",
  days_to_exam: 4,
  exam_title: "P1",
  daily_minutes: 20,
  minutes: { review: 5, new: 10, correction: 5 },
  review: [],
  new: [],
  correction: [],
};

const meData = {
  id: "u1",
  email: "ana@example.com",
  birth_date: null,
  username: "ana_s",
  display_name: "Ana Souza",
  bio: null,
  timezone: "America/Sao_Paulo",
  profile_visibility: "private",
  is_restricted_minor: true,
};

let settingsData: Record<string, unknown>;
const streakData = {
  current: 4,
  longest: 9,
  active_days_total: 15,
  today: { date: "2026-12-21", studied_seconds: 600, questions_answered: 2, active: true, goal_met: false },
  goal_minutes: 20,
  min_seconds: 300,
  min_questions: 5,
};

function route(rate: number | null) {
  apiMock.mockImplementation(async (path: string, opts?: { method?: string }) => {
    if (path.startsWith("/today")) return todayData;
    if (path === "/me") return meData;
    if (path === "/profiles/ana_s") return { id: "u1", username: "ana_s", followers_count: 12, following_count: 3, posts_count: 4 };
    if (path === "/follow-requests") return [{ id: "u9", username: "caio", display_name: "Caio" }];
    if (path === "/settings") return settingsData;
    if (path === "/activity/streak") return streakData;
    if (path === "/subjects") return [{ id: "s1", name: "Matemática", is_catalog: true }];
    if (path === "/stats/first-try-rate") return { total: rate === null ? 0 : 8, correct: 6, rate };
    if (path === "/stats/topics") return [stat];
    if (path === "/enrollments") return [{ subject_id: "s1", daily_minutes: 20 }];
    if (path === "/auth/logout" && opts?.method === "POST") return undefined;
    throw new Error(`rota inesperada ${path}`);
  });
}

beforeEach(() => {
  settingsData = { daily_goal_minutes: 20, streak_enabled: false, reminders_enabled: false, reminder_time: "19:00" };
  apiMock.mockReset();
  mockDelete.mockClear();
});

describe("tela Você", () => {
  test("não há interruptores decorativos de sequência de dias nem de lembretes", async () => {
    route(0.75);
    await renderScreen(<VoceScreen />);
    await screen.findByText("dias para a prova");
    expect(screen.queryByLabelText("Sequência de dias")).toBeNull();
    expect(screen.queryByLabelText("Lembretes")).toBeNull();
  });

  test("mostra o Hoje e os atalhos para Provas e Estatísticas", async () => {
    route(0.75);
    await renderScreen(<VoceScreen />);
    expect(await screen.findByText("dias para a prova")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Provas" }));
    expect(router.push).toHaveBeenCalledWith("/voce/provas");
    await fireEvent.press(screen.getByRole("button", { name: "Estatísticas" }));
    expect(router.push).toHaveBeenCalledWith("/voce/estatisticas");
  });

  test("o desempenho por assunto saiu da tela principal", async () => {
    route(0.75);
    await renderScreen(<VoceScreen />);
    await screen.findByText("dias para a prova");
    expect(screen.queryByText("Probabilidade condicional")).toBeNull();
  });

  test("mostra o perfil no topo", async () => {
    route(0.75);
    await renderScreen(<VoceScreen />);
    expect(await screen.findByText("Ana Souza")).toBeTruthy();
    expect(screen.getByText("@ana_s")).toBeTruthy();
    expect(await screen.findByText("12 seguidores")).toBeTruthy();
    expect(screen.getByText("3 seguindo")).toBeTruthy();
  });

  test("puxar para atualizar na tela Você relê os pedidos de seguir", async () => {
    route(0.75);
    const base = apiMock.getMockImplementation()!;
    let requests: unknown[] = [];
    apiMock.mockImplementation(async (path: string, opts?: object) =>
      path === "/follow-requests" ? requests : base(path, opts),
    );
    await renderScreen(<VoceScreen />);
    await screen.findByText("Ana Souza");
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith("/follow-requests"));
    expect(screen.queryByRole("button", { name: /Pedidos/ })).toBeNull();

    requests = [{ id: "u9", username: "caio", display_name: "Caio" }];
    await fireEvent(screen.getByTestId("voce-scroll"), "refresh");
    expect(await screen.findByRole("button", { name: "Pedidos (1)" })).toBeTruthy();
  });

  test("tem os atalhos Salvos, Pedidos (com o número real) e Bloqueados", async () => {
    route(0.75);
    await renderScreen(<VoceScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Pedidos (1)" }));
    expect(router.push).toHaveBeenLastCalledWith("/rede/pedidos");
    await fireEvent.press(screen.getByRole("button", { name: "Bloqueados" }));
    expect(router.push).toHaveBeenLastCalledWith("/voce/bloqueados");
    await fireEvent.press(screen.getByRole("button", { name: "Salvos" }));
    expect(router.push).toHaveBeenLastCalledWith("/rede/salvos");
  });

  test("mostra a meta de hoje e, com a sequência desligada, nada de sequência", async () => {
    route(0.75);
    await renderScreen(<VoceScreen />);
    expect(await screen.findByText("10 de 20 min")).toBeTruthy();
    expect(screen.queryByText(/Sequência atual/)).toBeNull();
  });

  test("com a sequência ligada mostra o cartão de sequência", async () => {
    settingsData = { ...settingsData, streak_enabled: true };
    route(0.75);
    await renderScreen(<VoceScreen />);
    expect(await screen.findByText("Sequência atual 4 dias")).toBeTruthy();
  });

  test("Sair chama POST /auth/logout e limpa os tokens", async () => {
    route(0.75);
    await renderScreen(<VoceScreen />);
    await fireEvent.press(await screen.findByText("Sair"));
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/auth/logout", {
        method: "POST",
        body: { refresh_token: "r" },
      }),
    );
    await waitFor(() => expect(mockDelete).toHaveBeenCalled());
  });

  test("Sair limpa os tokens mesmo se a chamada de logout falhar", async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/auth/logout") throw new Error("sem rede");
      if (path === "/me") return meData;
      if (path === "/settings") return settingsData;
      if (path === "/activity/streak") return streakData;
      if (path.startsWith("/today")) return todayData;
      if (path === "/stats/first-try-rate") return { total: 0, correct: 0, rate: null };
      return [];
    });
    await renderScreen(<VoceScreen />);
    await fireEvent.press(await screen.findByText("Sair"));
    await waitFor(() => expect(mockDelete).toHaveBeenCalled());
  });
});
