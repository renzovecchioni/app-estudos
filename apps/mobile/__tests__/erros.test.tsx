import { fireEvent, screen, waitFor } from "@testing-library/react-native";

import { api } from "@/api/client";
import type { Mistake } from "@/api/types";
import ErrosScreen from "@/app/(tabs)/aprender/erros/index";
import ErroDetalhe from "@/app/(tabs)/aprender/erros/[id]";

import { renderScreen, router } from "./helpers/render";

const mockParams = { id: "m1" };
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

const mistake = (over: Partial<Mistake> = {}): Mistake => ({
  id: "m1",
  attempt_id: "a1",
  question_id: "q1",
  topic_id: "t1",
  topic_name: "Probabilidade condicional",
  note: null,
  confirmed_at: null,
  created_at: "2026-12-18T12:00:00Z",
  ...over,
});

beforeEach(() => {
  apiMock.mockReset();
  router.push.mockReset();
});

describe("lista de erros", () => {
  test("sem erros mostra o estado vazio", async () => {
    apiMock.mockResolvedValue([]);
    await renderScreen(<ErrosScreen />);
    expect(await screen.findByText("Nenhum erro ainda")).toBeTruthy();
  });

  test("mostra assunto, data e selo de confirmado", async () => {
    apiMock.mockResolvedValue([
      mistake(),
      mistake({ id: "m2", topic_name: "Funções", confirmed_at: "2026-12-19T10:00:00Z" }),
    ]);
    await renderScreen(<ErrosScreen />);
    expect(await screen.findByText("Probabilidade condicional")).toBeTruthy();
    expect(screen.getByText("Funções")).toBeTruthy();
    expect(screen.getAllByText("Confirmado")).toHaveLength(1);
    expect(screen.getAllByText("18/12/2026")).toHaveLength(2);
  });

  test("o filtro Não confirmados chama a API com only_unconfirmed=true", async () => {
    apiMock.mockResolvedValue([]);
    await renderScreen(<ErrosScreen />);
    await screen.findByText("Nenhum erro ainda");
    await fireEvent.press(screen.getByText("Não confirmados"));
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith("/mistakes?only_unconfirmed=true"));
  });

  test("tocar num erro abre o detalhe", async () => {
    apiMock.mockResolvedValue([mistake()]);
    await renderScreen(<ErrosScreen />);
    await fireEvent.press(await screen.findByLabelText("Abrir erro em Probabilidade condicional"));
    expect(router.push).toHaveBeenCalledWith({ pathname: "/aprender/erros/[id]", params: { id: "m1" } });
  });
});

describe("detalhe do erro", () => {
  const question = {
    id: "q1",
    topic_id: "t1",
    statement: "Qual é P(A | B)?",
    choices: ["0,2", "0,5"],
    source: "autoral",
    license: null,
  };
  const solution = (step: string | null) => ({
    question_id: "q1",
    correct_answer: "0,5",
    short_solution: "Divida pelo total de B.",
    step_solution: step,
  });

  function route(step: string | null, list: Mistake[] = [mistake()]) {
    apiMock.mockImplementation(async (path: string, opts?: { method?: string; body?: unknown }) => {
      if (path.startsWith("/mistakes?")) return list;
      if (path === "/mistakes") return list;
      if (path === "/mistakes/m1/confirm") {
        return mistake({ confirmed_at: "2026-12-20T10:00:00Z", note: (opts?.body as { note: string }).note });
      }
      if (path === "/questions/q1") return question;
      if (path === "/questions/q1/solution") return solution(step);
      throw new Error(`rota inesperada ${path}`);
    });
  }

  test("mostra enunciado, resposta correta e solução curta", async () => {
    route(null);
    await renderScreen(<ErroDetalhe />);
    expect(await screen.findByText("Qual é P(A | B)?")).toBeTruthy();
    expect(await screen.findByText("0,5")).toBeTruthy();
    expect(screen.getByText("Divida pelo total de B.")).toBeTruthy();
  });

  test("esconde Ver passo a passo quando step_solution é null", async () => {
    route(null);
    await renderScreen(<ErroDetalhe />);
    await screen.findByText("Divida pelo total de B.");
    expect(screen.queryByText("Ver passo a passo")).toBeNull();
  });

  test("mostra Ver passo a passo quando existe e revela o texto", async () => {
    route("1) Conte os casos de B.");
    await renderScreen(<ErroDetalhe />);
    await fireEvent.press(await screen.findByText("Ver passo a passo"));
    expect(await screen.findByText("1) Conte os casos de B.")).toBeTruthy();
  });

  test("Confirmar que errei envia a anotação e marca como confirmado", async () => {
    route(null);
    await renderScreen(<ErroDetalhe />);
    await screen.findByText("Qual é P(A | B)?");
    await fireEvent.changeText(screen.getByLabelText("Anotação"), "Troquei a condição");
    await fireEvent.press(screen.getByText("Confirmar que errei"));
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/mistakes/m1/confirm", {
        method: "POST",
        body: { note: "Troquei a condição" },
      }),
    );
    expect(await screen.findByText("Confirmado")).toBeTruthy();
    expect(screen.queryByText("Confirmar que errei")).toBeNull();
  });

  test("a anotação aceita no máximo 2000 caracteres", async () => {
    route(null);
    await renderScreen(<ErroDetalhe />);
    await screen.findByText("Qual é P(A | B)?");
    expect(screen.getByLabelText("Anotação").props.maxLength).toBe(2000);
  });
});
