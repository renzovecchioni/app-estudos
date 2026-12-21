import { fireEvent, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { ApiError, api } from "@/api/client";
import PraticarScreen from "@/app/(tabs)/aprender/index";
import AssuntosScreen from "@/app/(tabs)/aprender/[subjectId]";
import type { TopicStat } from "@/api/types";
import { accuracyBySubject } from "@/lib/accuracy";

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

describe("accuracyBySubject", () => {
  test("soma acertos e tentativas de todos os assuntos da disciplina", () => {
    const result = accuracyBySubject([
      stat({ topic_id: "a", attempts: 4, correct: 3 }),
      stat({ topic_id: "b", attempts: 4, correct: 1 }),
      stat({ topic_id: "c", subject_id: "s-qui", attempts: 2, correct: 2 }),
    ]);
    expect(result).toEqual({ "s-fis": 0.5, "s-qui": 1 });
  });

  test("ignora disciplinas sem tentativas", () => {
    expect(accuracyBySubject([stat({ attempts: 0, correct: 0 })])).toEqual({});
  });

  test("lista vazia dá objeto vazio", () => {
    expect(accuracyBySubject([])).toEqual({});
  });
});

const subjects = [
  { id: "s-fis", name: "Física", is_catalog: true },
  { id: "s-qui", name: "Química", is_catalog: true },
];

describe("grade de disciplinas", () => {
  beforeEach(() => {
    apiMock.mockReset();
    router.push.mockReset();
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/subjects") return subjects;
      if (path === "/stats/topics") return [stat({ attempts: 4, correct: 3 })];
      throw new Error(`rota inesperada ${path}`);
    });
  });

  test("mostra o anel com a porcentagem de quem já tentou", async () => {
    await renderScreen(<PraticarScreen />);
    expect(await screen.findByText("Física")).toBeTruthy();
    expect(screen.getByText("75%")).toBeTruthy();
  });

  test("disciplina sem tentativas mostra traço, não 0%", async () => {
    await renderScreen(<PraticarScreen />);
    await screen.findByText("Química");
    expect(screen.getByText("—")).toBeTruthy();
    expect(screen.queryByText("0%")).toBeNull();
  });

  test("tocar na disciplina abre a lista de assuntos dela", async () => {
    await renderScreen(<PraticarScreen />);
    await fireEvent.press(await screen.findByText("Química"));
    expect(router.push).toHaveBeenCalledWith({
      pathname: "/aprender/[subjectId]",
      params: { subjectId: "s-qui" },
    });
  });

  test("o botão Caderno de erros abre a lista de erros", async () => {
    await renderScreen(<PraticarScreen />);
    await fireEvent.press(await screen.findByLabelText("Caderno de erros"));
    expect(router.push).toHaveBeenCalledWith("/aprender/erros");
  });

  test("no tema escuro o nome da matéria continua escuro sobre o cartão pastel", async () => {
    await renderScreen(<PraticarScreen />, { scheme: "dark" });
    const name = await screen.findByText("Física");
    expect(StyleSheet.flatten(name.props.style).color).toBe("#111111");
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
