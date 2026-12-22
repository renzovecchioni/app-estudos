import { fireEvent, screen, waitFor } from "@testing-library/react-native";

import { ApiError, api } from "@/api/client";
import ProvasScreen from "@/app/(tabs)/voce/provas";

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

const exam = (over: Record<string, unknown> = {}) => ({
  id: "e1",
  subject_id: "s-prob",
  subject_name: "Probabilidade",
  title: "P1",
  exam_date: "2027-01-10",
  days_left: 5,
  ...over,
});

let upcoming: unknown[];
let past: unknown[];
let enrollments: unknown[];

function serve() {
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    if (path === "/exams" && init?.method === "POST")
      return exam({ id: "novo", ...(init.body as Record<string, unknown>) });
    if (path.startsWith("/exams/") && init?.method === "PATCH") return exam(init.body as Record<string, unknown>);
    if (path.startsWith("/exams/") && init?.method === "DELETE") return undefined;
    if (path === "/exams?scope=upcoming") return upcoming;
    if (path === "/exams?scope=past") return past;
    if (path === "/enrollments") return enrollments;
    if (path === "/subjects")
      return [
        { id: "s-prob", name: "Probabilidade", is_catalog: true },
        { id: "s-fis", name: "Física", is_catalog: true },
      ];
    throw new Error(`rota inesperada ${path}`);
  });
}

const calls = (method: string, prefix = "/exams") =>
  apiMock.mock.calls.filter(([p, i]) => String(p).startsWith(prefix) && (i?.method ?? "GET") === method);

beforeEach(() => {
  apiMock.mockReset();
  upcoming = [exam(), exam({ id: "e2", title: "Final", days_left: 0, exam_date: "2026-12-21" })];
  past = [exam({ id: "e3", title: "Velha", days_left: -3, exam_date: "2026-12-18" })];
  enrollments = [{ subject_id: "s-prob", daily_minutes: 20 }, { subject_id: "s-fis", daily_minutes: 20 }];
  serve();
});

test("lista as próximas com o tempo restante por extenso", async () => {
  await renderScreen(<ProvasScreen />);
  expect(await screen.findByText("P1")).toBeTruthy();
  expect(screen.getByText("faltam 5 dias · 10/01/2027")).toBeTruthy();
  expect(screen.getByText("é hoje · 21/12/2026")).toBeTruthy();
});

test("a aba Anteriores mostra há N dias", async () => {
  await renderScreen(<ProvasScreen />);
  await screen.findByText("P1");
  await fireEvent.press(screen.getByRole("tab", { name: "Anteriores" }));
  expect(await screen.findByText("Velha")).toBeTruthy();
  expect(screen.getByText("há 3 dias · 18/12/2026")).toBeTruthy();
});

test("criar prova envia matéria, título e data em ISO", async () => {
  await renderScreen(<ProvasScreen />);
  await screen.findByText("P1");
  await fireEvent.press(screen.getByText("Física"));
  await fireEvent.changeText(screen.getByLabelText("Título"), "  Prova de Física  ");
  await fireEvent.changeText(screen.getByLabelText("Data (dd/mm/aaaa)"), "25/12/2026");
  await fireEvent.press(screen.getByRole("button", { name: "Adicionar prova" }));
  await waitFor(() => expect(calls("POST")).toHaveLength(1));
  expect(calls("POST")[0][1].body).toEqual({
    subject_id: "s-fis",
    title: "Prova de Física",
    exam_date: "2026-12-25",
  });
});

test("data inválida ou título vazio não chamam a API", async () => {
  await renderScreen(<ProvasScreen />);
  await screen.findByText("P1");
  await fireEvent.changeText(screen.getByLabelText("Título"), "P2");
  await fireEvent.changeText(screen.getByLabelText("Data (dd/mm/aaaa)"), "31/02/2026");
  await fireEvent.press(screen.getByRole("button", { name: "Adicionar prova" }));
  expect(await screen.findByText("Data inválida. Use dd/mm/aaaa.")).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText("Título"), "   ");
  await fireEvent.changeText(screen.getByLabelText("Data (dd/mm/aaaa)"), "25/12/2026");
  await fireEvent.press(screen.getByRole("button", { name: "Adicionar prova" }));
  expect(await screen.findByText("Dê um nome à prova.")).toBeTruthy();
  expect(calls("POST")).toHaveLength(0);
});

test("o limite de 50 provas mostra a mensagem do servidor", async () => {
  await renderScreen(<ProvasScreen />);
  await screen.findByText("P1");
  await fireEvent.changeText(screen.getByLabelText("Título"), "P9");
  await fireEvent.changeText(screen.getByLabelText("Data (dd/mm/aaaa)"), "25/12/2026");
  apiMock.mockImplementation(async (path: string, init?: { method?: string }) => {
    if (init?.method === "POST") throw new ApiError(409, "Limite de 50 provas atingido. Apague alguma.");
    return [];
  });
  await fireEvent.press(screen.getByRole("button", { name: "Adicionar prova" }));
  expect(await screen.findByText("Limite de 50 provas atingido. Apague alguma.")).toBeTruthy();
});

test("remover pede confirmação em dois toques", async () => {
  await renderScreen(<ProvasScreen />);
  await screen.findByText("P1");
  await fireEvent.press(screen.getAllByRole("button", { name: "Remover P1" })[0]);
  expect(calls("DELETE")).toHaveLength(0);
  await fireEvent.press(screen.getByRole("button", { name: "Confirmar remoção de P1" }));
  await waitFor(() => expect(calls("DELETE")).toHaveLength(1));
  expect(calls("DELETE")[0][0]).toBe("/exams/e1");
});

test("editar carrega a prova no formulário e salva só com PATCH", async () => {
  await renderScreen(<ProvasScreen />);
  await screen.findByText("P1");
  await fireEvent.press(screen.getByRole("button", { name: "Editar P1" }));
  expect(screen.getByDisplayValue("P1")).toBeTruthy();
  expect(screen.getByDisplayValue("10/01/2027")).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText("Título"), "P1 refeita");
  await fireEvent.press(screen.getByRole("button", { name: "Salvar alterações" }));
  await waitFor(() => expect(calls("PATCH")).toHaveLength(1));
  expect(calls("PATCH")[0][0]).toBe("/exams/e1");
  expect(calls("PATCH")[0][1].body).toEqual({ title: "P1 refeita", exam_date: "2027-01-10" });
  expect(calls("POST")).toHaveLength(0);
});

test("sem provas mostra o estado vazio", async () => {
  upcoming = [];
  await renderScreen(<ProvasScreen />);
  expect(await screen.findByText("Nenhuma prova cadastrada.")).toBeTruthy();
});

test("sem matéria matriculada orienta a adicionar uma antes", async () => {
  enrollments = [];
  upcoming = [];
  await renderScreen(<ProvasScreen />);
  expect(await screen.findByText("Adicione uma matéria na aba Aprender para cadastrar provas.")).toBeTruthy();
  expect(screen.queryByLabelText("Título")).toBeNull();
});

test("falha ao carregar oferece tentar de novo", async () => {
  apiMock.mockImplementation(async (path: string) => {
    if (path.startsWith("/exams")) throw new ApiError(0, "Sem conexão", true);
    return [];
  });
  await renderScreen(<ProvasScreen />);
  expect(await screen.findByText("Tentar de novo")).toBeTruthy();
});

test("renderiza no tema escuro", async () => {
  await renderScreen(<ProvasScreen />, { scheme: "dark" });
  expect(await screen.findByText("P1")).toBeTruthy();
});
