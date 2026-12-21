import { fireEvent, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { ApiError, api } from "@/api/client";
import PraticarScreen from "@/app/(tabs)/aprender/index";
import AssuntosScreen from "@/app/(tabs)/aprender/[subjectId]/index";
import type { SubjectCard, TopicStat } from "@/api/types";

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

const card = (over: Partial<SubjectCard>): SubjectCard => ({
  subject_id: "s-fis",
  name: "Física",
  is_catalog: true,
  exam_date: null,
  daily_minutes: 20,
  topic_count: 3,
  studied_seconds: 3720,
  answered: 4,
  correct: 2,
  accuracy: 0.5,
  progress: 0.25,
  ...over,
});

describe("cartões das matérias", () => {
  let cards: SubjectCard[];
  beforeEach(() => {
    cards = [card({}), card({ subject_id: "s-qui", name: "Química", accuracy: null, progress: null, studied_seconds: 0, answered: 0, correct: 0 })];
    apiMock.mockReset();
    router.push.mockReset();
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/learn/subjects") return cards;
      throw new Error(`rota inesperada ${path}`);
    });
  });

  test("mostra só as matérias devolvidas pela API, com horas e acerto", async () => {
    await renderScreen(<PraticarScreen />);
    expect(await screen.findByText("Física")).toBeTruthy();
    expect(screen.getByText("Química")).toBeTruthy();
    expect(screen.getByText("1 h 02 min estudados")).toBeTruthy();
    expect(screen.getByText("Acerto 50%")).toBeTruthy();
    expect(screen.getByText("25%")).toBeTruthy();
  });

  test("sem tentativas mostra o texto e o anel com traço, nunca 0%", async () => {
    await renderScreen(<PraticarScreen />);
    await screen.findByText("Química");
    expect(screen.getByText("Sem tentativas")).toBeTruthy();
    expect(screen.getByText("—")).toBeTruthy();
    expect(screen.queryByText("0%")).toBeNull();
    expect(screen.getByText("0 min estudados")).toBeTruthy();
  });

  test("o cartão resume tudo no rótulo de acessibilidade", async () => {
    await renderScreen(<PraticarScreen />);
    const label = (await screen.findByLabelText(/^Física/)).props.accessibilityLabel as string;
    expect(label).toContain("Progresso 25%");
    expect(label).toContain("1 h 02 min estudados");
    expect(label).toContain("Acerto 50%");
  });

  test("tocar no cartão abre os assuntos da matéria", async () => {
    await renderScreen(<PraticarScreen />);
    await fireEvent.press(await screen.findByText("Química"));
    expect(router.push).toHaveBeenCalledWith({
      pathname: "/aprender/[subjectId]",
      params: { subjectId: "s-qui" },
    });
  });

  test("o botão + leva à tela de adicionar matéria", async () => {
    await renderScreen(<PraticarScreen />);
    await fireEvent.press(await screen.findByLabelText("Adicionar matéria"));
    expect(router.push).toHaveBeenCalledWith("/aprender/adicionar");
  });

  test("o botão Caderno de erros abre a lista de erros", async () => {
    await renderScreen(<PraticarScreen />);
    await fireEvent.press(await screen.findByLabelText("Caderno de erros"));
    expect(router.push).toHaveBeenCalledWith("/aprender/erros");
  });

  test("sem matéria matriculada mostra estado vazio e mantém o botão +", async () => {
    cards = [];
    await renderScreen(<PraticarScreen />);
    expect(await screen.findByText("Nenhuma matéria ainda")).toBeTruthy();
    expect(screen.getByLabelText("Adicionar matéria")).toBeTruthy();
  });

  test("no tema escuro o texto sobre o cartão pastel continua escuro", async () => {
    await renderScreen(<PraticarScreen />, { scheme: "dark" });
    for (const text of ["Física", "Acerto 50%", "1 h 02 min estudados"]) {
      const node = await screen.findByText(text);
      expect(["#111111", "#55554F"]).toContain(StyleSheet.flatten(node.props.style).color);
    }
  });

  test("falha de rede mostra tentar de novo", async () => {
    apiMock.mockRejectedValue(new ApiError(0, "Sem conexão", true));
    await renderScreen(<PraticarScreen />);
    expect(await screen.findByLabelText("Tentar de novo")).toBeTruthy();
  });
});

describe("assuntos da disciplina", () => {
  const topics = [
    { id: "t-cond", subject_id: "s-fis", name: "Refração da luz" },
    { id: "t-vazio", subject_id: "s-fis", name: "Assunto sem questões" },
  ];
  const question = (id: string) => ({
    id,
    topic_id: "t-cond",
    statement: "?",
    choices: ["a", "b"],
    source: "x",
    license: null,
  });

  beforeEach(() => {
    apiMock.mockReset();
    router.push.mockReset();
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/subjects/s-fis/topics") return topics;
      if (path === "/stats/topics")
        return [stat({ topic_id: "t-cond", topic_name: "Refração da luz", attempts: 4, correct: 3 })];
      if (path === "/questions?topic_id=t-cond") return [question("q1"), question("q2")];
      if (path === "/questions?topic_id=t-vazio") return [];
      throw new Error(`rota inesperada ${path}`);
    });
  });

  test("tocar num assunto abre a sessão com as questões dele", async () => {
    await renderScreen(<AssuntosScreen />);
    await fireEvent.press(await screen.findByText("Refração da luz"));
    await screen.findByText("Refração da luz");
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
    await renderScreen(<AssuntosScreen />);
    await fireEvent.press(await screen.findByText("Assunto sem questões"));
    expect(await screen.findByText("Ainda não há questões neste assunto.")).toBeTruthy();
    expect(router.push).not.toHaveBeenCalled();
  });

  test("mostra quantas o aluno já acertou no assunto", async () => {
    await renderScreen(<AssuntosScreen />);
    expect(await screen.findByText("3 de 4 certas")).toBeTruthy();
  });
});
