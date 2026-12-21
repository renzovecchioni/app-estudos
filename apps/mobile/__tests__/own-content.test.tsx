import { fireEvent, screen } from "@testing-library/react-native";

import { ApiError, api } from "@/api/client";
import type { SubjectCard } from "@/api/types";
import { QuestionsSection } from "@/features/aprender/QuestionsSection";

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

const card = (over: Partial<SubjectCard>): SubjectCard => ({
  subject_id: "s-fis",
  name: "Física",
  is_catalog: true,
  exam_date: null,
  daily_minutes: 20,
  topic_count: 0,
  studied_seconds: 0,
  answered: 0,
  correct: 0,
  accuracy: null,
  progress: null,
  ...over,
});

let topics: { id: string; subject_id: string; name: string }[];
let questionFails: boolean;

const calls = (method: string, path: string) =>
  apiMock.mock.calls.filter(([p, i]) => p === path && (i?.method ?? "GET") === method);

beforeEach(() => {
  apiMock.mockReset();
  topics = [];
  questionFails = false;
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: { name?: string } }) => {
    if (path === "/learn/subjects")
      return [card({}), card({ subject_id: "s-own", name: "Cálculo", is_catalog: false })];
    if (/^\/subjects\/[^/]+\/topics$/.test(path) && init?.method === "POST") {
      const t = { id: "t-new", subject_id: path.split("/")[2], name: init.body!.name! };
      topics = [...topics, t];
      return t;
    }
    if (/^\/subjects\/[^/]+\/topics$/.test(path)) return topics;
    if (path.startsWith("/learn/subjects/") && path.includes("/questions")) return [];
    if (path.startsWith("/learn/subjects/") && path.includes("/attempts")) return [];
    if (path === "/questions" && init?.method === "POST") {
      if (questionFails) throw new ApiError(422, "Alternativas repetidas");
      return { id: "q-new" };
    }
    throw new Error(`rota inesperada ${path}`);
  });
});

test("não aparece em matéria do catálogo", async () => {
  await renderScreen(<QuestionsSection subjectId="s-fis" />);
  await screen.findByText("Nenhuma questão nova.");
  expect(screen.queryByText("Meu conteúdo")).toBeNull();
});

test("aparece em matéria própria, sem assuntos mostra a orientação e nenhuma questão", async () => {
  await renderScreen(<QuestionsSection subjectId="s-own" />);
  expect(await screen.findByText("Meu conteúdo")).toBeTruthy();
  expect(screen.getByText("Adicione um assunto e suas questões para começar.")).toBeTruthy();
  expect(screen.queryByLabelText("Resolver")).toBeNull();
});

test("adicionar assunto chama o endpoint e atualiza a lista", async () => {
  await renderScreen(<QuestionsSection subjectId="s-own" />);
  await fireEvent.changeText(await screen.findByLabelText("Novo assunto"), "  Limites  ");
  await fireEvent.press(screen.getByLabelText("Adicionar assunto"));
  expect(await screen.findByRole("button", { name: "Limites" })).toBeTruthy();
  const post = calls("POST", "/subjects/s-own/topics");
  expect(post).toHaveLength(1);
  expect(post[0][1].body).toEqual({ name: "Limites" });
  expect(screen.queryByText("Adicione um assunto e suas questões para começar.")).toBeNull();
});

test("assunto em branco mostra erro e não chama a API", async () => {
  await renderScreen(<QuestionsSection subjectId="s-own" />);
  await fireEvent.changeText(await screen.findByLabelText("Novo assunto"), "   ");
  await fireEvent.press(screen.getByLabelText("Adicionar assunto"));
  expect(await screen.findByText("Digite o nome do assunto.")).toBeTruthy();
  expect(calls("POST", "/subjects/s-own/topics")).toHaveLength(0);
});

async function fillQuestion({ markCorrect = true }: { markCorrect?: boolean } = {}) {
  await fireEvent.press(await screen.findByLabelText("Assunto da questão: Limites"));
  await fireEvent.changeText(screen.getByLabelText("Enunciado"), "Quanto vale lim 1/x?");
  await fireEvent.changeText(screen.getByLabelText("Alternativa 1"), "0");
  await fireEvent.changeText(screen.getByLabelText("Alternativa 2"), "  1  ");
  if (markCorrect) await fireEvent.press(screen.getByLabelText("Marcar alternativa 1 como correta"));
  await fireEvent.changeText(screen.getByLabelText("Solução curta"), "Tende a zero.");
}

test("sem correta marcada mostra mensagem e não chama a API", async () => {
  topics = [{ id: "t-lim", subject_id: "s-own", name: "Limites" }];
  await renderScreen(<QuestionsSection subjectId="s-own" />);
  await fillQuestion({ markCorrect: false });
  await fireEvent.press(screen.getByLabelText("Salvar questão"));
  expect(await screen.findByText("Marque a alternativa correta.")).toBeTruthy();
  expect(calls("POST", "/questions")).toHaveLength(0);
});

test("menos de 2 alternativas preenchidas não envia", async () => {
  topics = [{ id: "t-lim", subject_id: "s-own", name: "Limites" }];
  await renderScreen(<QuestionsSection subjectId="s-own" />);
  await fillQuestion();
  await fireEvent.changeText(screen.getByLabelText("Alternativa 2"), "   ");
  await fireEvent.press(screen.getByLabelText("Salvar questão"));
  expect(await screen.findByText("Preencha pelo menos 2 alternativas.")).toBeTruthy();
  expect(calls("POST", "/questions")).toHaveLength(0);
});

test("o payload tem topic_id, alternativas sem vazias e correta igual a uma delas", async () => {
  topics = [{ id: "t-lim", subject_id: "s-own", name: "Limites" }];
  await renderScreen(<QuestionsSection subjectId="s-own" />);
  await fillQuestion();
  await fireEvent.press(screen.getByLabelText("Adicionar alternativa")); // 3ª, deixada vazia
  await fireEvent.press(screen.getByLabelText("Salvar questão"));
  expect(await screen.findByText("Questão salva.")).toBeTruthy();
  const body = calls("POST", "/questions")[0][1].body;
  expect(body.topic_id).toBe("t-lim");
  expect(body.choices).toEqual(["0", "1"]);
  expect(body.choices).toContain(body.correct_answer);
  expect(body.correct_answer).toBe("0");
  expect(body.short_solution).toBe("Tende a zero.");
  expect(body.statement).toBe("Quanto vale lim 1/x?");
});

test("adicionar e remover alternativas respeita o mínimo de 2 e o máximo de 6", async () => {
  topics = [{ id: "t-lim", subject_id: "s-own", name: "Limites" }];
  await renderScreen(<QuestionsSection subjectId="s-own" />);
  await screen.findByLabelText("Alternativa 2");
  expect(screen.queryByLabelText("Remover alternativa 2")).toBeNull();
  for (let i = 0; i < 6; i++) {
    const add = screen.queryByLabelText("Adicionar alternativa");
    if (add) await fireEvent.press(add);
  }
  expect(screen.getByLabelText("Alternativa 6")).toBeTruthy();
  expect(screen.queryByLabelText("Alternativa 7")).toBeNull();
  expect(screen.queryByLabelText("Adicionar alternativa")).toBeNull();
  await fireEvent.press(screen.getByLabelText("Remover alternativa 6"));
  expect(screen.queryByLabelText("Alternativa 6")).toBeNull();
});

test("erro do servidor vira mensagem e mantém o formulário preenchido", async () => {
  topics = [{ id: "t-lim", subject_id: "s-own", name: "Limites" }];
  questionFails = true;
  await renderScreen(<QuestionsSection subjectId="s-own" />);
  await fillQuestion();
  await fireEvent.press(screen.getByLabelText("Salvar questão"));
  expect(await screen.findByText("Não foi possível salvar a questão. Confira os campos e tente de novo.")).toBeTruthy();
  expect(screen.getByLabelText("Enunciado").props.value).toBe("Quanto vale lim 1/x?");
});

test("renderiza no tema escuro", async () => {
  await renderScreen(<QuestionsSection subjectId="s-own" />, { scheme: "dark" });
  expect(await screen.findByText("Meu conteúdo")).toBeTruthy();
});
