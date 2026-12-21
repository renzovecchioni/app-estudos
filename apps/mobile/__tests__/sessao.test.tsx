import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { ApiError, api } from "@/api/client";
import SessaoScreen from "@/app/sessao";
import type { QueueItem } from "@/session/queue";

import { renderScreen, router } from "./helpers/render";

const mockParams: { queue: string } = { queue: "[]" };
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

const question = (id: string) => ({
  id,
  topic_id: "t1",
  statement: `Enunciado ${id}: qual é P(A|B)?`,
  choices: ["0,3", "0,48", "0,12"],
  source: "teste",
  license: null,
});

const attemptOut = (is_correct: boolean) => ({
  id: "a1",
  is_correct,
  correct_answer: "0,3",
  short_solution: "P(A|B) = 0,12/0,4 = 0,3.",
  mistake_id: is_correct ? null : "m1",
  review_stage: 0,
  next_review_at: "2026-12-21T00:00:00Z",
});

let stepSolution: string | null;
let attemptResult: () => Promise<unknown>;

function setQueue(items: QueueItem[]) {
  mockParams.queue = JSON.stringify(items);
}

const posts = () => apiMock.mock.calls.filter(([p]) => p === "/attempts");

beforeEach(() => {
  apiMock.mockReset();
  router.back.mockReset();
  stepSolution = "1) A condição é B.\n2) Denominador P(B).";
  attemptResult = async () => attemptOut(false);
  setQueue([{ questionId: "q1", topicName: "Condicional", kind: "review" }]);
  apiMock.mockImplementation(async (path: string) => {
    if (path === "/attempts") return attemptResult();
    if (path.endsWith("/saved")) return undefined;
    if (path.endsWith("/solution"))
      return {
        question_id: "q1",
        correct_answer: "0,3",
        short_solution: "P(A|B) = 0,12/0,4 = 0,3.",
        step_solution: stepSolution,
      };
    const id = path.split("/").pop()!;
    return question(id);
  });
});

test("mostra o enunciado e as alternativas com letras", async () => {
  await renderScreen(<SessaoScreen />);
  expect(await screen.findByText(/Enunciado q1/)).toBeTruthy();
  expect(screen.getByText("0,48")).toBeTruthy();
  expect(screen.getByText("A")).toBeTruthy();
});

test("dois toques seguidos numa alternativa enviam uma única resposta", async () => {
  attemptResult = () => new Promise((r) => setTimeout(() => r(attemptOut(false)), 30));
  await renderScreen(<SessaoScreen />);
  const choice = await screen.findByText("0,48");
  await fireEvent.press(choice);
  await fireEvent.press(choice);
  await screen.findByText("Errado", { exact: false });
  expect(posts()).toHaveLength(1);
});

test("resposta errada mostra Errado, a resposta certa e a solução curta", async () => {
  await renderScreen(<SessaoScreen />);
  await fireEvent.press(await screen.findByText("0,48"));
  expect(await screen.findByText("Errado")).toBeTruthy();
  expect(screen.getByText(/Resposta certa: 0,3/)).toBeTruthy();
  expect(screen.getByText("P(A|B) = 0,12/0,4 = 0,3.")).toBeTruthy();
});

test("resposta certa mostra Certo", async () => {
  attemptResult = async () => attemptOut(true);
  await renderScreen(<SessaoScreen />);
  await fireEvent.press(await screen.findByText("0,3"));
  expect(await screen.findByText("Certo")).toBeTruthy();
});

test("envia hint_used falso e seconds inteiro", async () => {
  await renderScreen(<SessaoScreen />);
  await fireEvent.press(await screen.findByText("0,48"));
  await screen.findByText("Errado");
  const body = posts()[0][1].body;
  expect(body).toMatchObject({ question_id: "q1", answer: "0,48", hint_used: false });
  expect(Number.isInteger(body.seconds) && body.seconds >= 0).toBe(true);
});

test("sem passo a passo (null) o botão não aparece", async () => {
  stepSolution = null;
  await renderScreen(<SessaoScreen />);
  await fireEvent.press(await screen.findByText("0,48"));
  await screen.findByText("Errado");
  await waitFor(() => expect(apiMock.mock.calls.some(([p]) => String(p).endsWith("/solution"))).toBe(true));
  expect(screen.queryByLabelText("Ver passo a passo")).toBeNull();
});

test("com passo a passo, o botão aparece e abre a explicação", async () => {
  await renderScreen(<SessaoScreen />);
  await fireEvent.press(await screen.findByText("0,48"));
  await fireEvent.press(await screen.findByLabelText("Ver passo a passo"));
  expect(screen.getByText(/Denominador P\(B\)/)).toBeTruthy();
});

test("falha de rede ao responder oferece tentar de novo e mantém a escolha", async () => {
  attemptResult = async () => {
    throw new ApiError(0, "Sem conexão", true);
  };
  await renderScreen(<SessaoScreen />);
  await fireEvent.press(await screen.findByText("0,48"));
  const retry = await screen.findByLabelText("Tentar de novo");
  attemptResult = async () => attemptOut(false);
  await fireEvent.press(retry);
  expect(await screen.findByText("Errado")).toBeTruthy();
  expect(posts().map(([, i]) => i.body.answer)).toEqual(["0,48", "0,48"]);
});

test("ao fim da fila mostra o resumo com os acertos", async () => {
  setQueue([
    { questionId: "q1", topicName: "A", kind: "new" },
    { questionId: "q2", topicName: "B", kind: "new" },
  ]);
  let n = 0;
  attemptResult = async () => attemptOut(n++ === 0);
  await renderScreen(<SessaoScreen />);
  await fireEvent.press(await screen.findByText("0,3"));
  await fireEvent.press(await screen.findByLabelText("Próxima"));
  await fireEvent.press(await screen.findByText("0,48"));
  await fireEvent.press(await screen.findByLabelText("Concluir"));
  expect(await screen.findByText("Sessão concluída")).toBeTruthy();
  expect(screen.getByText("1 de 2 certas")).toBeTruthy();
});

test("fila vazia mostra mensagem e permite voltar", async () => {
  setQueue([]);
  await renderScreen(<SessaoScreen />);
  expect(await screen.findByText("Nada para estudar agora")).toBeTruthy();
  await fireEvent.press(screen.getByLabelText("Voltar"));
  expect(router.back).toHaveBeenCalled();
});

test("no tema escuro o texto do cartão de resultado continua escuro (sobre pastel) e o enunciado fica claro", async () => {
  await renderScreen(<SessaoScreen />, { scheme: "dark" });
  const statement = await screen.findByText(/Enunciado q1/);
  expect(StyleSheet.flatten(statement.props.style).color).toBe("#F4F3EE");
  await fireEvent.press(screen.getByText("0,48"));
  const solution = await screen.findByText("P(A|B) = 0,12/0,4 = 0,3.");
  expect(StyleSheet.flatten(solution.props.style).color).toBe("#111111");
});

test("depois de responder, Salvar questão chama PUT e alterna para Remover dos salvos", async () => {
  await renderScreen(<SessaoScreen />);
  expect(screen.queryByLabelText("Salvar questão")).toBeNull();
  await fireEvent.press(await screen.findByText("0,48"));
  await fireEvent.press(await screen.findByLabelText("Salvar questão"));
  expect(await screen.findByLabelText("Remover dos salvos")).toBeTruthy();
  const saved = apiMock.mock.calls.filter(([p]) => p === "/questions/q1/saved");
  expect(saved.map(([, i]) => i?.method)).toEqual(["PUT"]);
  await fireEvent.press(screen.getByLabelText("Remover dos salvos"));
  await screen.findByLabelText("Salvar questão");
  const after = apiMock.mock.calls.filter(([p]) => p === "/questions/q1/saved");
  expect(after.map(([, i]) => i?.method)).toEqual(["PUT", "DELETE"]);
});
