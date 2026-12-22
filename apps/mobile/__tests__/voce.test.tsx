import { fireEvent, screen, waitFor } from "@testing-library/react-native";

import { api } from "@/api/client";
import VoceScreen from "@/app/(tabs)/voce/index";

import { renderScreen } from "./helpers/render";

jest.mock("expo-router", () => ({
  useRouter: () => require("./helpers/render").router,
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
  test("sem dados mostra Ainda sem dados", async () => {
    route(null);
    await renderScreen(<VoceScreen />);
    expect(await screen.findByText("Ainda sem dados")).toBeTruthy();
  });

  test("mostra a taxa de primeira tentativa em porcentagem", async () => {
    route(0.75);
    await renderScreen(<VoceScreen />);
    expect(await screen.findByLabelText("Acerto na primeira tentativa: 75%")).toBeTruthy();
  });

  test("lista o acerto por assunto e os minutos diários", async () => {
    route(0.75);
    await renderScreen(<VoceScreen />);
    expect(await screen.findByText("Probabilidade condicional")).toBeTruthy();
    expect(await screen.findByText("20 min por dia")).toBeTruthy();
  });

  test("não há interruptores decorativos de sequência de dias nem de lembretes", async () => {
    route(0.75);
    await renderScreen(<VoceScreen />);
    await screen.findByText("Probabilidade condicional");
    expect(screen.queryByLabelText("Sequência de dias")).toBeNull();
    expect(screen.queryByLabelText("Lembretes")).toBeNull();
  });

  test("mostra o Hoje e o desempenho na mesma tela", async () => {
    route(0.75);
    await renderScreen(<VoceScreen />);
    expect(await screen.findByText("dias para a prova")).toBeTruthy();
    expect(await screen.findByLabelText("Acerto na primeira tentativa: 75%")).toBeTruthy();
  });

  test("mostra o perfil no topo", async () => {
    route(0.75);
    await renderScreen(<VoceScreen />);
    expect(await screen.findByText("Ana Souza")).toBeTruthy();
    expect(screen.getByText("@ana_s")).toBeTruthy();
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
