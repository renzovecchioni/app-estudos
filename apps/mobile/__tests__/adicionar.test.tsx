import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";

import { ApiError, api } from "@/api/client";
import AdicionarScreen from "@/app/(tabs)/aprender/adicionar";

import { renderScreen, router } from "./helpers/render";

let mockParams: { q?: string; subjectId?: string } = {};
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

const fis = { id: "s-fis", name: "Física", is_catalog: true, topic_count: 5, matched_topics: [] };
const qui = { id: "s-qui", name: "Química", is_catalog: true, topic_count: 3, matched_topics: [] };
const enrollment = { subject_id: "s-fis", daily_minutes: 20 };

function calls(method: string, prefix: string) {
  return apiMock.mock.calls.filter(
    ([path, init]) => String(path).startsWith(prefix) && (init?.method ?? "GET") === method,
  );
}

beforeEach(() => {
  mockParams = {};
  apiMock.mockReset();
  router.replace.mockReset();
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    if (path === "/enrollments" && !init?.method) return [enrollment];
    if (path.startsWith("/enrollments/") && init?.method === "PUT")
      return { subject_id: path.split("/")[2], ...(init.body as object) };
    if (path === "/subjects" && init?.method === "POST")
      return { id: "s-nova", name: (init.body as { name: string }).name, is_catalog: false, topic_count: 0, matched_topics: [] };
    if (path === "/subjects") return [fis, qui];
    if (path === "/subjects?q=cond")
      return [{ ...fis, id: "s-prob", name: "Probabilidade", matched_topics: ["Probabilidade condicional"] }];
    if (path === "/subjects?q=fis") return [fis, { ...qui, id: "s-fq", name: "Físico-química" }, { ...fis, id: "s-own", name: "Física", is_catalog: false }];
    if (path === "/subjects?q=zzz") return [];
    throw new Error(`rota inesperada ${path}`);
  });
});

test("lista as matérias e marca como Adicionada a que já está matriculada", async () => {
  await renderScreen(<AdicionarScreen />);
  expect(await screen.findByText("Química")).toBeTruthy();
  expect(screen.getByText("5 assuntos")).toBeTruthy();
  expect(await screen.findByText("Adicionada")).toBeTruthy();
});

test("matéria já adicionada não dispara matrícula", async () => {
  await renderScreen(<AdicionarScreen />);
  await screen.findByText("Adicionada");
  await fireEvent.press(screen.getByText("Física"));
  expect(calls("PUT", "/enrollments/")).toHaveLength(0);
  expect(router.replace).not.toHaveBeenCalled();
});

test("tocar numa matéria nova matricula e abre a matéria", async () => {
  await renderScreen(<AdicionarScreen />);
  await screen.findByText("Adicionada");
  await fireEvent.press(await screen.findByText("Química"));
  await act(async () => {});
  const put = calls("PUT", "/enrollments/s-qui");
  expect(put).toHaveLength(1);
  expect(put[0][1].body).toEqual({ daily_minutes: 20 });
  expect(router.replace).toHaveBeenCalledWith({
    pathname: "/aprender/[subjectId]",
    params: { subjectId: "s-qui" },
  });
});

describe("busca com debounce", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test("só consulta a API com q depois de 300 ms parado", async () => {
    await renderScreen(<AdicionarScreen />);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });
    await fireEvent.changeText(screen.getByLabelText("Buscar matéria ou assunto"), "cond");
    await act(async () => {
      await jest.advanceTimersByTimeAsync(299);
    });
    expect(calls("GET", "/subjects?q=")).toHaveLength(0);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(2);
    });
    expect(calls("GET", "/subjects?q=cond")).toHaveLength(1);
    expect(await screen.findByText("Assunto: Probabilidade condicional")).toBeTruthy();
  });

  test("sem resultado mostra a mensagem apontando para Outros", async () => {
    await renderScreen(<AdicionarScreen />);
    await fireEvent.changeText(screen.getByLabelText("Buscar matéria ou assunto"), "zzz");
    await act(async () => {
      await jest.advanceTimersByTimeAsync(400);
    });
    expect(
      await screen.findByText("Nenhuma matéria encontrada. Use Outros para criar a sua."),
    ).toBeTruthy();
  });
});

describe("Outros", () => {
  async function openOthers() {
    await renderScreen(<AdicionarScreen />);
    await fireEvent.press(await screen.findByLabelText("Criar minha matéria"));
  }

  test("cria a matéria e depois matricula, nessa ordem", async () => {
    await openOthers();
    await fireEvent.changeText(screen.getByLabelText("Nome da matéria"), "  Cálculo  ");
    await fireEvent.press(screen.getByLabelText("Criar e adicionar"));
    await act(async () => {});
    const order = apiMock.mock.calls
      .filter(([p, i]) => (p === "/subjects" && i?.method === "POST") || (String(p).startsWith("/enrollments/") && i?.method === "PUT"))
      .map(([p]) => p);
    expect(order).toEqual(["/subjects", "/enrollments/s-nova"]);
    expect(calls("POST", "/subjects")[0][1].body).toEqual({ name: "Cálculo" });
    expect(router.replace).toHaveBeenCalledWith({
      pathname: "/aprender/[subjectId]",
      params: { subjectId: "s-nova" },
    });
  });

  test("nome em branco mostra erro local e não chama a API", async () => {
    await openOthers();
    await fireEvent.changeText(screen.getByLabelText("Nome da matéria"), "   ");
    await fireEvent.press(screen.getByLabelText("Criar e adicionar"));
    expect(await screen.findByText("Digite o nome da matéria.")).toBeTruthy();
    expect(calls("POST", "/subjects")).toHaveLength(0);
  });

  test("falha de rede mostra mensagem e não navega", async () => {
    await openOthers();
    apiMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path === "/subjects" && init?.method === "POST") throw new ApiError(0, "Sem conexão", true);
      return [];
    });
    await fireEvent.changeText(screen.getByLabelText("Nome da matéria"), "Cálculo");
    await fireEvent.press(screen.getByLabelText("Criar e adicionar"));
    expect(await screen.findByText("Não foi possível criar a matéria. Tente de novo.")).toBeTruthy();
    expect(router.replace).not.toHaveBeenCalled();
  });
});

test("no tema escuro a tela renderiza", async () => {
  await renderScreen(<AdicionarScreen />, { scheme: "dark" });
  expect(await screen.findByText("Química")).toBeTruthy();
});

test("vindo da busca da Rede, a matéria já chega digitada e é buscada", async () => {
  mockParams = { q: "cond" };
  await renderScreen(<AdicionarScreen />);
  expect(screen.getByLabelText("Buscar matéria ou assunto").props.value).toBe("cond");
  expect(await screen.findByText("Probabilidade")).toBeTruthy();
  await waitFor(() => expect(calls("GET", "/subjects?q=cond")).toHaveLength(1));
});

test("com subjectId, a matéria escolhida na busca vem primeiro e com a marca em texto", async () => {
  mockParams = { q: "fis", subjectId: "s-own" };
  await renderScreen(<AdicionarScreen />);
  const buttons = await screen.findAllByRole("button", { name: /Adicionar|já adicionada/ });
  expect(buttons.map((b) => b.props.accessibilityLabel)).toEqual([
    "Adicionar Física, encontrada na busca",
    "Física, já adicionada",
    "Adicionar Físico-química",
  ]);
  expect(screen.getAllByText("Encontrada na busca")).toHaveLength(1);
  // o fluxo normal continua: tocar adiciona essa matéria
  await fireEvent.press(buttons[0]);
  await waitFor(() => expect(calls("PUT", "/enrollments/s-own")).toHaveLength(1));
});

test("sem subjectId a ordem é a da API e não há marca", async () => {
  mockParams = { q: "fis" };
  await renderScreen(<AdicionarScreen />);
  const buttons = await screen.findAllByRole("button", { name: /Adicionar|já adicionada/ });
  expect(buttons.map((b) => b.props.accessibilityLabel)).toEqual([
    "Física, já adicionada",
    "Adicionar Físico-química",
    "Adicionar Física",
  ]);
  expect(screen.queryByText("Encontrada na busca")).toBeNull();
});

test("subjectId que não está na lista é ignorado, sem erro", async () => {
  mockParams = { q: "fis", subjectId: "nao-existe" };
  await renderScreen(<AdicionarScreen />);
  const buttons = await screen.findAllByRole("button", { name: /Adicionar|já adicionada/ });
  expect(buttons).toHaveLength(3);
  expect(screen.queryByText("Encontrada na busca")).toBeNull();
});
