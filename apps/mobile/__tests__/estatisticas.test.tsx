import { fireEvent, screen, waitFor, within } from "@testing-library/react-native";

import { ApiError, api } from "@/api/client";
import EstatisticasScreen from "@/app/(tabs)/voce/estatisticas";

import { renderScreen } from "./helpers/render";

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

const line = (name: string, answered: number, correct: number, over: Record<string, unknown> = {}) => ({
  subject_id: `s-${name}`,
  name,
  studied_seconds: 600,
  answered,
  correct,
  accuracy: answered ? correct / answered : null,
  ...over,
});

const empty = (period = "week") => ({
  period,
  studied_seconds_total: 0,
  studied_seconds_last_7d: 0,
  answered: 0,
  correct: 0,
  incorrect: 0,
  accuracy: null,
  first_try: { total: 0, correct: 0, rate: null },
  series: {
    granularity: "day",
    points: Array.from({ length: 7 }, (_, i) => ({ date: `2026-12-${15 + i}`, seconds: 0 })),
  },
  subjects: [],
  goal: { goal_minutes: 20, days_in_period: 7, days_met: 0, rate: null },
});

let overview: (period: string) => unknown;

beforeEach(() => {
  apiMock.mockReset();
  overview = (period) => empty(period);
  apiMock.mockImplementation(async (path: string) => {
    if (path.startsWith("/learn/overview")) return overview(new URL(`http://x${path}`).searchParams.get("period")!);
    if (path === "/stats/first-try-rate") return { total: 0, correct: 0, rate: null };
    if (path === "/stats/topics") return [];
    if (path === "/enrollments") return [];
    if (path === "/subjects") return [];
    throw new Error(`rota inesperada ${path}`);
  });
});

const overviewCalls = () => apiMock.mock.calls.filter(([p]) => String(p).startsWith("/learn/overview"));

test("usuário vazio mostra estados vazios e nenhum 0% inventado", async () => {
  await renderScreen(<EstatisticasScreen />);
  expect(await screen.findByText("Resolva questões para ver seu desempenho.")).toBeTruthy();
  expect(screen.getByText("Resolva mais questões para ver isso.")).toBeTruthy();
  expect(screen.getByLabelText("Cumprimento das metas: Ainda sem dados")).toBeTruthy();
  expect(screen.queryByText("0%")).toBeNull();
  expect(screen.getByLabelText("Acerto: —")).toBeTruthy();
});

test("com dados mostra os números da API", async () => {
  overview = (period) => ({
    ...empty(period),
    studied_seconds_total: 7500,
    studied_seconds_last_7d: 3600,
    answered: 20,
    correct: 15,
    incorrect: 5,
    accuracy: 0.75,
    first_try: { total: 12, correct: 6, rate: 0.5 },
    subjects: [line("Física", 20, 15)],
  });
  await renderScreen(<EstatisticasScreen />);
  expect(await screen.findByText("2 h 05 min")).toBeTruthy();
  expect(screen.getByText("1 h 00 min")).toBeTruthy();
  expect(screen.getByLabelText("Respondidas: 20")).toBeTruthy();
  expect(screen.getByLabelText("Acerto: 75%")).toBeTruthy();
  expect(screen.getByLabelText("Acerto na 1ª tentativa: 50%")).toBeTruthy();
});

test("matérias com maior dificuldade: até 3, menor acerto primeiro, mínimo de 5 tentativas", async () => {
  overview = (period) => ({
    ...empty(period),
    subjects: [
      line("Alfa", 10, 4), // 40%
      line("Beta", 8, 7), // 88%
      line("Gama", 4, 0), // 0% mas só 4 tentativas: fora
      line("Delta", 5, 3), // 60%
      line("Epsilon", 6, 3), // 50%
    ],
  });
  await renderScreen(<EstatisticasScreen />);
  const box = within(await screen.findByTestId("dificuldade"));
  const names = box.getAllByTestId("dificuldade-item").map((n) => within(n).getAllByText(/^[A-Z]/)[0].props.children);
  expect(names).toEqual(["Alfa", "Epsilon", "Delta"]);
  expect(box.queryByText("Gama")).toBeNull();
  expect(box.queryByText("Beta")).toBeNull();
});

test("matéria com 4 tentativas não entra na lista de dificuldade", async () => {
  overview = (period) => ({ ...empty(period), subjects: [line("Gama", 4, 0)] });
  await renderScreen(<EstatisticasScreen />);
  expect(await screen.findByText("Resolva mais questões para ver isso.")).toBeTruthy();
});

test("cumprimento das metas mostra dias cumpridos de dias do período", async () => {
  overview = (period) => ({
    ...empty(period),
    goal: { goal_minutes: 5, days_in_period: 7, days_met: 2, rate: 2 / 7 },
  });
  await renderScreen(<EstatisticasScreen />);
  expect(await screen.findByLabelText("Cumprimento das metas: 2 de 7 dias")).toBeTruthy();
});

test("um único dia no período fica no singular", async () => {
  overview = (period) => ({
    ...empty(period),
    goal: { goal_minutes: 5, days_in_period: 1, days_met: 0, rate: 0 },
  });
  await renderScreen(<EstatisticasScreen />);
  expect(await screen.findByLabelText("Cumprimento das metas: 0 de 1 dia")).toBeTruthy();
});

test("trocar o período chama a API com o novo period", async () => {
  await renderScreen(<EstatisticasScreen />);
  await screen.findByText("Resolva questões para ver seu desempenho.");
  expect(overviewCalls()[0][0]).toBe("/learn/overview?period=week");
  await fireEvent.press(screen.getByText("Mês"));
  await waitFor(() => expect(overviewCalls().map(([p]) => p)).toContain("/learn/overview?period=month"));
  await fireEvent.press(screen.getByText("Tudo"));
  await waitFor(() => expect(overviewCalls().map(([p]) => p)).toContain("/learn/overview?period=all"));
});

test("a seção de desempenho por assunto continua na tela", async () => {
  apiMock.mockImplementation(async (path: string) => {
    if (path.startsWith("/learn/overview")) return empty();
    if (path === "/stats/first-try-rate") return { total: 8, correct: 6, rate: 0.75 };
    if (path === "/stats/topics")
      return [
        {
          topic_id: "t1",
          topic_name: "Probabilidade condicional",
          subject_id: "s1",
          subject_name: "Matemática",
          attempts: 4,
          correct: 3,
          correct_without_hint: 3,
          accuracy: 0.75,
        },
      ];
    if (path === "/enrollments") return [{ subject_id: "s1", daily_minutes: 20 }];
    if (path === "/subjects") return [{ id: "s1", name: "Matemática", is_catalog: true }];
    throw new Error(path);
  });
  await renderScreen(<EstatisticasScreen />);
  expect(await screen.findByText("Probabilidade condicional")).toBeTruthy();
  expect(await screen.findByText("20 min por dia")).toBeTruthy();
  expect(await screen.findByLabelText("Acerto na primeira tentativa: 75%")).toBeTruthy();
});

test("erro de rede mostra tentar de novo e recarrega", async () => {
  apiMock.mockImplementation(async (path: string) => {
    if (path.startsWith("/learn/overview")) throw new ApiError(0, "Sem conexão", true);
    if (path === "/stats/first-try-rate") return { total: 0, correct: 0, rate: null };
    return [];
  });
  await renderScreen(<EstatisticasScreen />);
  const retry = await screen.findByText("Tentar de novo");
  const before = overviewCalls().length;
  await fireEvent.press(retry);
  await waitFor(() => expect(overviewCalls().length).toBeGreaterThan(before));
});

test("renderiza no tema escuro", async () => {
  await renderScreen(<EstatisticasScreen />, { scheme: "dark" });
  expect(await screen.findByText("Resolva questões para ver seu desempenho.")).toBeTruthy();
});
