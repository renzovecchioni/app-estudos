import { fireEvent, screen } from "@testing-library/react-native";

import { ApiError, api } from "@/api/client";
import type { SubjectCard, TopicStat } from "@/api/types";
import SubjectScreen from "@/app/(tabs)/aprender/[subjectId]/index";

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

const card: SubjectCard = {
  subject_id: "s-fis",
  name: "Física",
  is_catalog: true,
  exam_date: null,
  daily_minutes: 20,
  topic_count: 2,
  studied_seconds: 7200,
  answered: 4,
  correct: 3,
  accuracy: 0.75,
  progress: 0.5,
};

const overview = (over: Record<string, unknown> = {}) => ({
  period: "week",
  studied_seconds_total: 7200,
  studied_seconds_last_7d: 1800,
  answered: 4,
  correct: 3,
  incorrect: 1,
  accuracy: 0.75,
  first_try: { total: 2, correct: 1, rate: 0.5 },
  topics: [
    { topic_id: "t-ref", name: "Refração da luz", answered: 4, correct: 3, accuracy: 0.75, progress: 0.5 },
    { topic_id: "t-vazio", name: "Assunto sem questões", answered: 0, correct: 0, accuracy: null, progress: null },
  ],
  series: {
    granularity: "day",
    points: Array.from({ length: 7 }, (_, i) => ({
      date: `2026-03-${String(4 + i).padStart(2, "0")}`,
      seconds: i === 6 ? 1800 : 0,
    })),
  },
  ...over,
});

const empty = overview({
  studied_seconds_total: 0,
  studied_seconds_last_7d: 0,
  answered: 0,
  correct: 0,
  incorrect: 0,
  accuracy: null,
  first_try: { total: 0, correct: 0, rate: null },
  topics: [],
  series: { granularity: "day", points: Array.from({ length: 7 }, (_, i) => ({ date: `2026-03-0${i + 1}`, seconds: 0 })) },
});

const stat = (over: Partial<TopicStat>): TopicStat => ({
  topic_id: "t",
  topic_name: "T",
  subject_id: "s-fis",
  subject_name: "Física",
  attempts: 0,
  correct: 0,
  correct_without_hint: 0,
  accuracy: 0,
  ...over,
});

let overviewBody: unknown;
function overviewCalls() {
  return apiMock.mock.calls.map(([p]) => String(p)).filter((p) => p.includes("/overview"));
}

beforeEach(() => {
  apiMock.mockReset();
  router.push.mockReset();
  router.back.mockReset();
  overviewBody = overview();
  apiMock.mockImplementation(async (path: string) => {
    if (path === "/learn/subjects") return [card];
    if (path.startsWith("/learn/subjects/s-fis/overview")) {
      const period = new URL(`http://x${path}`).searchParams.get("period");
      return { ...(overviewBody as object), period };
    }
    if (path === "/subjects/s-fis/topics")
      return [
        { id: "t-cond", subject_id: "s-fis", name: "Refração da luz" },
        { id: "t-vazio", subject_id: "s-fis", name: "Assunto sem questões" },
      ];
    if (path === "/stats/topics")
      return [stat({ topic_id: "t-cond", topic_name: "Refração da luz", attempts: 4, correct: 3 })];
    if (path === "/questions?topic_id=t-cond")
      return ["q1", "q2"].map((id) => ({ id, topic_id: "t-cond", statement: "?", choices: ["a", "b"], source: "x", license: null }));
    if (path === "/questions?topic_id=t-vazio") return [];
    throw new Error(`rota inesperada ${path}`);
  });
});

describe("Visão geral", () => {
  test("mostra o nome da matéria e os valores reais do overview", async () => {
    await renderScreen(<SubjectScreen />);
    expect(await screen.findByText("Física")).toBeTruthy();
    expect(await screen.findByText("2 h 00 min")).toBeTruthy();
    expect(screen.getByText("30 min")).toBeTruthy();
    expect(screen.getByText("Respondidas")).toBeTruthy();
    expect(screen.getByLabelText("Respondidas: 4")).toBeTruthy();
    expect(screen.getByLabelText("Certas: 3")).toBeTruthy();
    expect(screen.getByLabelText("Erradas: 1")).toBeTruthy();
    expect(screen.getByLabelText("Acerto: 75%")).toBeTruthy();
    expect(screen.getByLabelText("Acerto na 1ª tentativa: 50%")).toBeTruthy();
    expect(screen.getByText("Refração da luz")).toBeTruthy();
    expect(screen.getByText("75% · progresso 50%")).toBeTruthy();
    expect(screen.getByText("sem dados")).toBeTruthy();
  });

  test("1ª tentativa nula mostra traço", async () => {
    overviewBody = overview({ first_try: { total: 0, correct: 0, rate: null } });
    await renderScreen(<SubjectScreen />);
    expect(await screen.findByLabelText("Acerto na 1ª tentativa: —")).toBeTruthy();
  });

  test("trocar para Mês refaz a chamada com period=month", async () => {
    await renderScreen(<SubjectScreen />);
    await screen.findByText("2 h 00 min");
    expect(overviewCalls()).toEqual(["/learn/subjects/s-fis/overview?period=week"]);
    await fireEvent.press(screen.getByText("Mês"));
    await screen.findByText("2 h 00 min");
    expect(overviewCalls()).toContain("/learn/subjects/s-fis/overview?period=month");
    await fireEvent.press(screen.getByText("Tudo"));
    await screen.findByText("2 h 00 min");
    expect(overviewCalls()).toContain("/learn/subjects/s-fis/overview?period=all");
  });

  test("overview vazio mostra os estados vazios e nenhum percentual", async () => {
    overviewBody = empty;
    await renderScreen(<SubjectScreen />);
    expect(await screen.findByText("Nenhum tempo registrado neste período.")).toBeTruthy();
    expect(screen.getByText("Resolva questões para ver seu desempenho.")).toBeTruthy();
    expect(screen.getByText("Esta matéria ainda não tem assuntos.")).toBeTruthy();
    expect(screen.queryByText(/\d+%/)).toBeNull();
    expect(screen.getByLabelText("Acerto: —")).toBeTruthy();
  });

  test("erro da API mostra tentar de novo", async () => {
    apiMock.mockRejectedValue(new ApiError(0, "Sem conexão", true));
    await renderScreen(<SubjectScreen />);
    expect(await screen.findByLabelText("Tentar de novo")).toBeTruthy();
  });

  test("renderiza no tema escuro", async () => {
    await renderScreen(<SubjectScreen />, { scheme: "dark" });
    expect(await screen.findByText("2 h 00 min")).toBeTruthy();
  });

  test("o botão Começar estudo abre o cronômetro da matéria", async () => {
    await renderScreen(<SubjectScreen />);
    await fireEvent.press(await screen.findByLabelText("Começar estudo"));
    expect(router.push).toHaveBeenCalledWith({
      pathname: "/aprender/[subjectId]/estudar",
      params: { subjectId: "s-fis" },
    });
  });

  test("Voltar retorna à lista", async () => {
    await renderScreen(<SubjectScreen />);
    await fireEvent.press(await screen.findByLabelText("Voltar"));
    expect(router.back).toHaveBeenCalled();
  });
});

describe("Questões (assuntos da matéria)", () => {
  async function openQuestions() {
    await renderScreen(<SubjectScreen />);
    await fireEvent.press(await screen.findByText("Questões"));
  }

  test("tocar num assunto abre a sessão com as questões dele", async () => {
    await openQuestions();
    await fireEvent.press(await screen.findByLabelText("Praticar Refração da luz"));
    await new Promise((r) => setTimeout(r, 0));
    expect(router.push).toHaveBeenCalledWith({
      pathname: "/sessao",
      params: {
        queue: JSON.stringify([
          { questionId: "q1", topicName: "Refração da luz", kind: "new" },
          { questionId: "q2", topicName: "Refração da luz", kind: "new" },
        ]),
      },
    });
  });

  test("assunto sem questões avisa e não abre a sessão", async () => {
    await openQuestions();
    await fireEvent.press(await screen.findByLabelText("Praticar Assunto sem questões"));
    expect(await screen.findByText("Ainda não há questões neste assunto.")).toBeTruthy();
    expect(router.push).not.toHaveBeenCalled();
  });

  test("mostra quantas o aluno já acertou no assunto", async () => {
    await openQuestions();
    expect(await screen.findByText("3 de 4 certas")).toBeTruthy();
  });
});
