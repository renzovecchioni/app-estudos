import { fireEvent, screen } from "@testing-library/react-native";

import { ApiError, api } from "@/api/client";
import { QuestionsSection } from "@/features/aprender/QuestionsSection";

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

const q = (id: string, topic: string, saved = false) => ({
  id,
  topic_id: topic === "Refração" ? "t-ref" : "t-lei",
  topic_name: topic,
  statement: `Enunciado ${id}`,
  choices: ["a", "b"],
  source: "x",
  license: null,
  saved,
});

const attempt = (id: string, correct: boolean) => ({
  id,
  question_id: `q-${id}`,
  topic_name: "Refração",
  statement: `Questão do histórico ${id}`,
  answer: "a",
  is_correct: correct,
  created_at: "2026-03-10T15:00:00Z",
});

let byScope: Record<string, unknown[]>;
let history: unknown[][];

const urls = () => apiMock.mock.calls.map(([p]) => String(p));
const methods = (path: string) =>
  apiMock.mock.calls.filter(([p]) => p === path).map(([, i]) => i?.method ?? "GET");

beforeEach(() => {
  apiMock.mockReset();
  router.push.mockReset();
  byScope = {
    new: [q("q1", "Refração"), q("q2", "Leis de Newton")],
    wrong: [],
    saved: [q("q3", "Refração", true)],
    all: [],
  };
  history = [[attempt("a1", true), attempt("a2", false)]];
  apiMock.mockImplementation(async (path: string) => {
    if (path === "/subjects/s-fis/topics")
      return [
        { id: "t-ref", subject_id: "s-fis", name: "Refração" },
        { id: "t-lei", subject_id: "s-fis", name: "Leis de Newton" },
      ];
    const m = /^\/learn\/subjects\/s-fis\/questions\?(.*)$/.exec(path);
    if (m) {
      const p = new URLSearchParams(m[1]);
      const all = byScope[p.get("scope")!] ?? [];
      const offset = Number(p.get("offset") ?? 0);
      return all.slice(offset, offset + Number(p.get("limit") ?? 20));
    }
    const h = /^\/learn\/subjects\/s-fis\/attempts\?(.*)$/.exec(path);
    if (h) return history[Number(new URLSearchParams(h[1]).get("offset")) / 20] ?? [];
    if (path.endsWith("/saved")) return undefined;
    throw new Error(`rota inesperada ${path}`);
  });
});

test("começa em Novas e lista enunciado e assunto", async () => {
  await renderScreen(<QuestionsSection subjectId="s-fis" />);
  expect(await screen.findByText("Enunciado q1")).toBeTruthy();
  expect(screen.getByText("Enunciado q2")).toBeTruthy();
  expect(urls()).toContain("/learn/subjects/s-fis/questions?scope=new&limit=20&offset=0");
});

test("trocar o escopo refaz a chamada com scope=", async () => {
  await renderScreen(<QuestionsSection subjectId="s-fis" />);
  await screen.findByText("Enunciado q1");
  await fireEvent.press(screen.getByText("Salvas"));
  expect(await screen.findByText("Enunciado q3")).toBeTruthy();
  expect(urls()).toContain("/learn/subjects/s-fis/questions?scope=saved&limit=20&offset=0");
  expect(screen.queryByText("Enunciado q1")).toBeNull();
});

test("filtro de assunto envia topic_id", async () => {
  await renderScreen(<QuestionsSection subjectId="s-fis" />);
  await screen.findByText("Enunciado q1");
  await fireEvent.press(await screen.findByRole("button", { name: "Leis de Newton" }));
  await screen.findByText("Enunciado q1");
  expect(urls().some((u) => u.includes("scope=new") && u.includes("topic_id=t-lei"))).toBe(true);
});

test.each([
  ["Novas", "new", "Nenhuma questão nova."],
  ["Erradas", "wrong", "Nenhum erro por revisar."],
  ["Salvas", "saved", "Nenhuma questão salva."],
  ["Todas", "all", "Esta matéria ainda não tem questões."],
])("escopo %s vazio mostra a mensagem certa", async (label, scope, message) => {
  byScope[scope] = [];
  await renderScreen(<QuestionsSection subjectId="s-fis" />);
  if (scope !== "new") await fireEvent.press(await screen.findByText(label));
  expect(await screen.findByText(message)).toBeTruthy();
});

test("Resolver abre a sessão com a fila exata dos itens listados", async () => {
  await renderScreen(<QuestionsSection subjectId="s-fis" />);
  await fireEvent.press(await screen.findByLabelText("Resolver"));
  expect(router.push).toHaveBeenCalledWith({
    pathname: "/sessao",
    params: {
      queue: JSON.stringify([
        { questionId: "q1", topicName: "Refração", kind: "new", subjectId: "s-fis" },
        { questionId: "q2", topicName: "Leis de Newton", kind: "new", subjectId: "s-fis" },
      ]),
    },
  });
});

test("sem questões o botão Resolver não aparece", async () => {
  byScope.new = [];
  await renderScreen(<QuestionsSection subjectId="s-fis" />);
  await screen.findByText("Nenhuma questão nova.");
  expect(screen.queryByLabelText("Resolver")).toBeNull();
});

test("salvar chama PUT e remover dos salvos chama DELETE", async () => {
  await renderScreen(<QuestionsSection subjectId="s-fis" />);
  await fireEvent.press(await screen.findByLabelText("Salvar questão 1"));
  await screen.findByText("Enunciado q1");
  expect(methods("/questions/q1/saved")).toEqual(["PUT"]);
  await fireEvent.press(screen.getByText("Salvas"));
  await fireEvent.press(await screen.findByLabelText("Remover dos salvos questão 1"));
  await screen.findByText("Enunciado q3");
  expect(methods("/questions/q3/saved")).toEqual(["DELETE"]);
});

test("histórico mostra Certa/Errada em texto, assunto e data", async () => {
  await renderScreen(<QuestionsSection subjectId="s-fis" />);
  expect(await screen.findByText("Certa")).toBeTruthy();
  expect(screen.getByText("Errada")).toBeTruthy();
  expect(screen.getByText("Histórico de tentativas")).toBeTruthy();
  expect(screen.getAllByText(/10\/03\/2026/).length).toBeGreaterThan(0);
});

test("Ver mais do histórico pede offset=20", async () => {
  history = [
    Array.from({ length: 20 }, (_, i) => attempt(`p${i}`, true)),
    [attempt("segunda-pagina", false)],
  ];
  await renderScreen(<QuestionsSection subjectId="s-fis" />);
  await fireEvent.press(await screen.findByLabelText("Ver mais"));
  expect(await screen.findByText("Questão do histórico segunda-pagina")).toBeTruthy();
  expect(urls()).toContain("/learn/subjects/s-fis/attempts?limit=20&offset=20");
});

test("Ver mais questões carrega a próxima página e Resolver usa todas as carregadas", async () => {
  byScope.new = Array.from({ length: 21 }, (_, i) => q(`n${i}`, "Refração"));
  await renderScreen(<QuestionsSection subjectId="s-fis" />);
  await screen.findByText("Enunciado n0");
  expect(screen.queryByText("Enunciado n20")).toBeNull();
  await fireEvent.press(screen.getByLabelText("Ver mais questões"));
  expect(await screen.findByText("Enunciado n20")).toBeTruthy();
  expect(urls()).toContain("/learn/subjects/s-fis/questions?scope=new&limit=20&offset=20");
  expect(screen.queryByLabelText("Ver mais questões")).toBeNull(); // a segunda página veio incompleta
  await fireEvent.press(screen.getByLabelText("Resolver"));
  const queue = JSON.parse(router.push.mock.calls.at(-1)[0].params.queue);
  expect(queue).toHaveLength(21);
});

test("com menos de uma página não oferece Ver mais", async () => {
  await renderScreen(<QuestionsSection subjectId="s-fis" />);
  await screen.findByText("Certa");
  expect(screen.queryByLabelText("Ver mais")).toBeNull();
  expect(screen.queryByLabelText("Ver mais questões")).toBeNull();
});

test("atalho para o Caderno de erros", async () => {
  await renderScreen(<QuestionsSection subjectId="s-fis" />);
  await fireEvent.press(await screen.findByLabelText("Caderno de erros"));
  expect(router.push).toHaveBeenCalledWith("/aprender/erros");
});

test("erro ao carregar mostra tentar de novo", async () => {
  apiMock.mockRejectedValue(new ApiError(0, "Sem conexão", true));
  await renderScreen(<QuestionsSection subjectId="s-fis" />);
  expect((await screen.findAllByLabelText("Tentar de novo")).length).toBeGreaterThan(0);
});

test("renderiza no tema escuro", async () => {
  await renderScreen(<QuestionsSection subjectId="s-fis" />, { scheme: "dark" });
  expect(await screen.findByText("Enunciado q1")).toBeTruthy();
});
