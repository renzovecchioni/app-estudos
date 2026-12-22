import { fireEvent, screen, waitFor } from "@testing-library/react-native";

import { api } from "@/api/client";
import SequenciaScreen from "@/app/(tabs)/voce/sequencia";
import { GoalCard } from "@/features/voce/GoalCard";
import { StreakCard } from "@/features/voce/StreakCard";

import { renderScreen, router } from "./helpers/render";

jest.mock("expo-router", () => ({
  useRouter: () => require("./helpers/render").router,
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;

const todayRow = (over: Record<string, unknown> = {}) => ({
  date: "2026-12-21",
  studied_seconds: 0,
  questions_answered: 0,
  active: false,
  goal_met: false,
  ...over,
});

const streak = (over: Record<string, unknown> = {}) => ({
  current: 3,
  longest: 7,
  active_days_total: 12,
  today: todayRow(),
  goal_minutes: 20,
  min_seconds: 300,
  min_questions: 5,
  ...over,
});

let settings: Record<string, unknown>;
let streakData: Record<string, unknown>;

beforeEach(() => {
  apiMock.mockReset();
  router.push.mockReset();
  settings = { daily_goal_minutes: 20, streak_enabled: true, reminders_enabled: false, reminder_time: "19:00" };
  streakData = streak();
  apiMock.mockImplementation(async (path: string) => {
    if (path === "/settings") return settings;
    if (path === "/activity/streak") return streakData;
    if (path.startsWith("/activity/calendar")) return [];
    throw new Error(`rota inesperada ${path}`);
  });
});

const streakCalls = () => apiMock.mock.calls.filter(([p]) => p === "/activity/streak");

describe("GoalCard", () => {
  test("mostra 12 de 20 min sem dizer cumprida", async () => {
    streakData = streak({ today: todayRow({ studied_seconds: 12 * 60 }) });
    await renderScreen(<GoalCard />);
    expect(await screen.findByText("12 de 20 min")).toBeTruthy();
    expect(screen.queryByText("Meta cumprida")).toBeNull();
  });

  test("diz Meta cumprida quando goal_met", async () => {
    streakData = streak({ today: todayRow({ studied_seconds: 25 * 60, goal_met: true }) });
    await renderScreen(<GoalCard />);
    expect(await screen.findByText("25 de 20 min")).toBeTruthy();
    expect(screen.getByText("Meta cumprida")).toBeTruthy();
  });

  test("usuário novo mostra 0 de 20 min, sem erro", async () => {
    streakData = streak({ current: 0, longest: 0, active_days_total: 0 });
    await renderScreen(<GoalCard />);
    expect(await screen.findByText("0 de 20 min")).toBeTruthy();
  });

  test("Configurar meta leva às configurações", async () => {
    await renderScreen(<GoalCard />);
    await fireEvent.press(await screen.findByRole("button", { name: "Configurar meta" }));
    expect(router.push).toHaveBeenCalledWith("/voce/configuracoes");
  });
});

describe("StreakCard", () => {
  test("desligada: não aparece e a API de sequência nem é chamada", async () => {
    settings = { ...settings, streak_enabled: false };
    await renderScreen(<StreakCard />);
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith("/settings"));
    expect(screen.queryByText(/Sequência atual/)).toBeNull();
    expect(streakCalls()).toHaveLength(0);
  });

  test("ligada: mostra os três números, a regra e o link do calendário", async () => {
    await renderScreen(<StreakCard />);
    expect(await screen.findByText("Sequência atual 3 dias")).toBeTruthy();
    expect(screen.getByText("Maior sequência 7 dias")).toBeTruthy();
    expect(screen.getByText("Dias ativos 12")).toBeTruthy();
    expect(screen.getByText("1 dia conta com 5 minutos de estudo ou 5 questões respondidas.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Ver calendário" }));
    expect(router.push).toHaveBeenCalledWith("/voce/sequencia");
  });

  test("singular: 1 dia", async () => {
    streakData = streak({ current: 1, longest: 1 });
    await renderScreen(<StreakCard />);
    expect(await screen.findByText("Sequência atual 1 dia")).toBeTruthy();
  });
});

describe("tela sequência", () => {
  test("desligada: convida a ativar em Configurações", async () => {
    settings = { ...settings, streak_enabled: false };
    await renderScreen(<SequenciaScreen />);
    expect(await screen.findByText("Ative a sequência em Configurações")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Abrir configurações" }));
    expect(router.push).toHaveBeenCalledWith("/voce/configuracoes");
  });

  test("ligada: mostra o calendário do mês atual e os números", async () => {
    await renderScreen(<SequenciaScreen />);
    expect(await screen.findByText("dezembro de 2026")).toBeTruthy();
    expect(screen.getByText("Sequência atual 3 dias")).toBeTruthy();
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith("/activity/calendar?month=2026-12"));
  });

  test("navegar para o mês anterior pede o calendário daquele mês", async () => {
    await renderScreen(<SequenciaScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Mês anterior" }));
    expect(await screen.findByText("novembro de 2026")).toBeTruthy();
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith("/activity/calendar?month=2026-11"));
  });

  test("virada de ano: de janeiro volta a dezembro do ano anterior", async () => {
    streakData = streak({ today: todayRow({ date: "2027-01-05" }) });
    await renderScreen(<SequenciaScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Mês anterior" }));
    expect(await screen.findByText("dezembro de 2026")).toBeTruthy();
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith("/activity/calendar?month=2026-12"));
  });
});
