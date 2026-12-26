import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, waitFor } from "@testing-library/react-native";
import { Slot } from "expo-router";
import { renderRouter, screen } from "expo-router/testing-library";

import { ApiError, api } from "@/api/client";
import * as TabsLayout from "@/app/(tabs)/_layout";
import GenerationScreen from "@/app/(tabs)/ia/criar/[id]";
import CreateScreen from "@/app/(tabs)/ia/criar/index";
import * as IaLayout from "@/app/(tabs)/ia/_layout";
import { ThemeProvider } from "@/ui/theme";

import { consent, generation, me, RESULTS, usage } from "./helpers/ai";

// A árvore REAL do roteador: o acompanhamento é EMPILHADO sobre o formulário, e o que este teste guarda
// (Voltar ou "Ajustar o pedido" achando o formulário como estava; a nova tentativa trocando a tela em
// vez de empilhar; apagar não deixando uma tela morta) só existe no estado de navegação de verdade.
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/lib/reminders", () => ({ remindersSupported: false, syncReminder: jest.fn() }));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;
const ENROLLMENTS = [{ subject_id: "s1", daily_minutes: 20 }];
const SUBJECT = {
  subject_id: "s1", name: "Probabilidade", is_catalog: true, exam_date: null, daily_minutes: 20, topic_count: 1,
  studied_seconds: 0, answered: 0, correct: 0, accuracy: null, progress: null,
};

let client: QueryClient;
let status: "failed" | "running" | "ready";
let created: number;

beforeEach(() => {
  status = "failed";
  created = 0;
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  apiMock.mockReset().mockImplementation(async (path: string, init?: { method?: string }) => {
    const method = init?.method ?? "GET";
    if (path === "/me") return me();
    if (path === "/enrollments") return ENROLLMENTS;
    if (path === "/settings") return {};
    if (path === "/ai/usage") return usage();
    if (path === "/ai/consent") return consent();
    if (path === "/learn/subjects") return [SUBJECT];
    if (path === "/ai/generations" && method === "POST") return { id: `n${++created}`, status: "queued" };
    if (path.startsWith("/ai/generations?")) return { items: [], next_cursor: null };
    if (path.startsWith("/ai/generations/")) {
      if (method === "DELETE") return undefined;
      const id = path.split("/")[3];
      return {
        ...generation({ id, kind: "summary", status, error_code: status === "failed" ? "output_too_long" : null }),
        result: status === "ready" ? RESULTS.summary : null,
      };
    }
    throw new ApiError(500, `rota inesperada ${method} ${path}`);
  });
});
afterEach(() => client.clear());

let view: Awaited<ReturnType<typeof renderRouter>>;
const open = async (initialUrl: string) => void (view = await renderRouter(routes, { initialUrl }));

const Empty = () => null;
const routes = {
  _layout: () => (
    <QueryClientProvider client={client}>
      <ThemeProvider scheme="light">
        <Slot />
      </ThemeProvider>
    </QueryClientProvider>
  ),
  "(tabs)/_layout": TabsLayout,
  "(tabs)/ia/_layout": IaLayout,
  "(tabs)/ia/index": Empty,
  "(tabs)/ia/criar/index": CreateScreen,
  "(tabs)/ia/criar/[id]": GenerationScreen,
  "(tabs)/rede/index": Empty,
  "(tabs)/comunidades/index": Empty,
  "(tabs)/aprender/index": Empty,
  "(tabs)/voce/index": Empty,
};

/** As telas empilhadas na aba IA, de baixo para cima. */
function stack(): string[] {
  type State = { routes: { name: string; state?: State }[] };
  const find = (state?: State): State | undefined =>
    state?.routes.map((r) => (r.name === "ia" ? r.state : find(r.state))).find(Boolean);
  return find(view.getRouterState() as State)!.routes.map((r) => r.name);
}
const deletes = () => apiMock.mock.calls.filter(([, i]) => i?.method === "DELETE").map(([p]) => p);
const press = async (name: string | RegExp) => fireEvent.press(await screen.findByRole("button", { name }));

/** Preenche o formulário com um texto e cria. */
async function createFromText(text: string) {
  await press("Resumo");
  await press("Matéria Probabilidade");
  await press("Texto colado");
  await fireEvent.changeText(await screen.findByLabelText("Texto para a IA"), text);
  await press("Criar material");
  await waitFor(() => expect(view.getPathname()).toBe("/ia/criar/n1"));
}

describe("navegação de Criar materiais", () => {
  test("o acompanhamento vai por cima do formulário e 'Ajustar o pedido' volta com tudo preenchido", async () => {
    await open("/ia/criar");
    await createFromText("Capítulo sobre Bayes");
    expect(stack()).toEqual(["index", "criar/index", "criar/[id]"]);
    expect(await screen.findByText(/Peça menos itens|Use uma fonte mais curta/)).toBeTruthy();

    await press("Ajustar o pedido");
    await waitFor(() => expect(view.getPathname()).toBe("/ia/criar"));
    expect(stack()).toEqual(["index", "criar/index"]);
    // Nada a refazer: o tipo, a matéria e o texto continuam lá.
    expect(screen.getByRole("button", { name: "Resumo" }).props.accessibilityState.selected).toBe(true);
    expect(screen.getByLabelText("Texto para a IA").props.value).toBe("Capítulo sobre Bayes");
  });

  test("tentar de novo troca a tela em vez de empilhar outra", async () => {
    await open("/ia/criar");
    await createFromText("Capítulo sobre Bayes");
    await press("Tentar de novo");
    await waitFor(() => expect(view.getPathname()).toBe("/ia/criar/n2"));
    // Um acompanhamento só por cima do formulário: Voltar não passa por gerações antigas.
    expect(stack()).toEqual(["index", "criar/index", "criar/[id]"]);
    await waitFor(() => expect(deletes()).toEqual(["/ai/generations/n1"]));
  });

  test("cancelar uma criação em andamento volta ao formulário", async () => {
    status = "running";
    await open("/ia/criar");
    await createFromText("Capítulo sobre Bayes");
    await screen.findByText("Gerando…");
    await press("Cancelar criação");
    await press("Confirmar cancelamento");
    await waitFor(() => expect(view.getPathname()).toBe("/ia/criar"));
    expect(deletes()).toEqual(["/ai/generations/n1"]);
    expect(stack()).toEqual(["index", "criar/index"]);
  });

  test("aberta direto (sem formulário embaixo): apagar o rascunho leva ao hub", async () => {
    status = "ready";
    await open("/ia/criar/g1");
    await screen.findByText("Ideia central");
    await press("Apagar rascunho");
    await press("Confirmar exclusão");
    await waitFor(() => expect(view.getPathname()).toBe("/ia"));
    expect(stack()).toEqual(["index"]);
    expect(deletes()).toEqual(["/ai/generations/g1"]);
  });
});
