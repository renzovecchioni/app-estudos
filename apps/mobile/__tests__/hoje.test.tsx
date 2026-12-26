import { fireEvent, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { ApiError, api } from "@/api/client";
import { HojeSection } from "@/features/hoje/HojeSection";
import type { Today } from "@/api/types";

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

const today = (over: Partial<Today> = {}): Today => ({
  subject_id: "s-prob",
  exam_date: "2026-12-25",
  days_to_exam: 5,
  exam_title: "P1",
  daily_minutes: 20,
  minutes: { review: 5, new: 10, correction: 5 },
  review: [{ topic_id: "t1", topic_name: "Probabilidade condicional", due_at: "2026-12-20", question_id: "q-r" }],
  new: [{ question_id: "q-n", topic_id: "t2" }],
  correction: [{ mistake_id: "m1", topic_id: "t3", topic_name: "Teorema de Bayes", question_id: "q-c" }],
  ...over,
});

let todayResponse: () => Promise<unknown>;
const enrollments = [{ subject_id: "s-prob", daily_minutes: 20 }];
const subjects = [
  { id: "s-prob", name: "Probabilidade", is_catalog: true },
  { id: "s-fis", name: "Física", is_catalog: true },
];

beforeEach(() => {
  apiMock.mockReset();
  router.push.mockReset();
  todayResponse = async () => today();
  apiMock.mockImplementation(async (path: string) => {
    if (path.startsWith("/today")) return todayResponse();
    if (path === "/enrollments") return enrollments;
    if (path === "/subjects") return subjects;
    throw new Error(`rota inesperada ${path}`);
  });
});

test("mostra a contagem regressiva até a prova", async () => {
  await renderScreen(<HojeSection />);
  expect(await screen.findByText("5")).toBeTruthy();
  expect(screen.getByText("dias para a prova")).toBeTruthy();
});

test("um dia restante usa o singular", async () => {
  todayResponse = async () => today({ days_to_exam: 1 });
  await renderScreen(<HojeSection />);
  expect(await screen.findByText("dia para a prova")).toBeTruthy();
});

test("mostra o título da próxima prova junto da contagem", async () => {
  await renderScreen(<HojeSection />);
  expect(await screen.findByText("P1 · 25/12/2026")).toBeTruthy();
});

test("sem prova futura não há contagem e o cartão leva a Provas", async () => {
  todayResponse = async () => today({ exam_date: null, days_to_exam: null, exam_title: null });
  await renderScreen(<HojeSection />);
  expect(await screen.findByText("Qual é a data da sua prova?")).toBeTruthy();
  expect(screen.queryByText(/dias? para a prova/)).toBeNull();
  expect(screen.queryByText("Sua prova já passou")).toBeNull();
  await fireEvent.press(screen.getByLabelText("Adicionar prova"));
  expect(router.push).toHaveBeenCalledWith("/voce/provas");
});

test("prova hoje mostra zero dias, sem contagem negativa", async () => {
  todayResponse = async () => today({ days_to_exam: 0 });
  await renderScreen(<HojeSection />);
  expect(await screen.findByText("0")).toBeTruthy();
});

test("mostra a divisão de minutos entre revisão, novas e correção", async () => {
  await renderScreen(<HojeSection />);
  expect(await screen.findByText("Revisão · 5 min")).toBeTruthy();
  expect(screen.getByText("Novas · 10 min")).toBeTruthy();
  expect(screen.getByText("Correção · 5 min")).toBeTruthy();
});

test("Começar abre a sessão com a fila na ordem revisão, novas, correção", async () => {
  await renderScreen(<HojeSection />);
  await fireEvent.press(await screen.findByLabelText("Começar"));
  const queue = [
    { questionId: "q-r", topicName: "Probabilidade condicional", kind: "review", subjectId: "s-prob" },
    { questionId: "q-n", topicName: "Questão nova", kind: "new", subjectId: "s-prob" },
    { questionId: "q-c", topicName: "Teorema de Bayes", kind: "correction", subjectId: "s-prob" },
  ];
  expect(router.push).toHaveBeenCalledWith({
    pathname: "/sessao",
    params: { queue: JSON.stringify(queue) },
  });
});

test("revisão sem questão disponível aparece como concluída e fora da fila", async () => {
  todayResponse = async () =>
    today({
      review: [{ topic_id: "t1", topic_name: "Condicional", due_at: "2026-12-20", question_id: null }],
      new: [],
      correction: [],
    });
  await renderScreen(<HojeSection />);
  expect(await screen.findByText("Condicional")).toBeTruthy();
  expect(screen.getByText("Concluído")).toBeTruthy();
  expect(screen.getByText("Tudo em dia por hoje")).toBeTruthy();
  await fireEvent.press(screen.getByLabelText("Começar"));
  expect(router.push).not.toHaveBeenCalled();
});

test("falha de rede mostra tentar de novo e recarrega", async () => {
  todayResponse = async () => {
    throw new ApiError(0, "Sem conexão", true);
  };
  await renderScreen(<HojeSection />);
  const retry = await screen.findByLabelText("Tentar de novo");
  todayResponse = async () => today();
  await fireEvent.press(retry);
  expect(await screen.findByText("dias para a prova")).toBeTruthy();
});

test("Redistribuir chama a API de redistribuição", async () => {
  await renderScreen(<HojeSection />);
  await fireEvent.press(await screen.findByLabelText("Redistribuir"));
  expect(apiMock).toHaveBeenCalledWith("/today/redistribute", { method: "POST" });
});

test("com mais de uma matrícula, escolher a disciplina pede o Hoje dela", async () => {
  apiMock.mockImplementation(async (path: string) => {
    if (path.startsWith("/today")) return todayResponse();
    if (path === "/enrollments")
      return [...enrollments, { subject_id: "s-fis", daily_minutes: 20 }];
    if (path === "/subjects") return subjects;
    throw new Error(`rota inesperada ${path}`);
  });
  await renderScreen(<HojeSection />);
  await fireEvent.press(await screen.findByText("Física"));
  expect(apiMock).toHaveBeenCalledWith("/today?subject_id=s-fis");
});

test("no tema escuro a contagem sobre o cartão azul continua escura", async () => {
  await renderScreen(<HojeSection />, { scheme: "dark" });
  const days = await screen.findByText("5");
  expect(StyleSheet.flatten(days.props.style).color).toBe("#111111");
});

test("Estudar com cronômetro abre a configuração com a matéria do dia", async () => {
  await renderScreen(<HojeSection />);
  await fireEvent.press(await screen.findByRole("button", { name: "Estudar com cronômetro" }));
  expect(router.push).toHaveBeenCalledWith({
    pathname: "/aprender/foco",
    params: { subjectId: "s-prob" },
  });
});
