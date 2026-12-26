import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, waitFor } from "@testing-library/react-native";
import { Slot } from "expo-router";
import { renderRouter, screen } from "expo-router/testing-library";

import { ApiError, api } from "@/api/client";
import * as TabsLayout from "@/app/(tabs)/_layout";
import * as IaLayout from "@/app/(tabs)/ia/_layout";
import TutorChatScreen from "@/app/(tabs)/ia/tutor/[id]";
import TutorListScreen from "@/app/(tabs)/ia/tutor/index";
import { ThemeProvider } from "@/ui/theme";

import { consent, conversation, me, tutorMessage, usage } from "./helpers/ai";

// A árvore REAL do roteador, como em `navegacao-entre-abas`: o defeito que este teste guarda (Voltar
// parando numa conversa que já foi apagada) só existe no estado de navegação de verdade.
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/lib/reminders", () => ({ remindersSupported: false, syncReminder: jest.fn() }));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;

/** Sem matrícula o layout das abas redireciona para o onboarding. */
const ENROLLMENTS = [{ subject_id: "s1", daily_minutes: 20 }];

let gone: boolean;
let client: QueryClient;

beforeEach(() => {
  gone = false;
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  apiMock.mockReset().mockImplementation(async (path: string, init?: { method?: string }) => {
    const method = init?.method ?? "GET";
    if (path === "/me") return me();
    if (path === "/enrollments") return ENROLLMENTS;
    if (path === "/settings") return {};
    if (path === "/ai/usage") return usage();
    if (path === "/ai/consent") return consent();
    if (path === "/ai/conversations/c1") {
      if (method === "DELETE") {
        gone = true;
        return undefined;
      }
      if (gone) throw new ApiError(404, "Conversa não encontrada");
      return { ...conversation({ message_count: 2 }), messages: [tutorMessage({ content: "Oi" })] };
    }
    if (path.startsWith("/ai/conversations")) {
      return { items: gone ? [] : [conversation({ message_count: 2 })], next_cursor: null };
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
  "(tabs)/ia/tutor/index": TutorListScreen,
  "(tabs)/ia/tutor/[id]": TutorChatScreen,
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
const deletes = () => apiMock.mock.calls.filter(([, i]) => i?.method === "DELETE");

describe("apagar a conversa (dois toques) e voltar sem ficar preso numa tela morta", () => {
  test("aberta pela lista: o primeiro toque so pede confirmacao, o segundo apaga e volta a lista", async () => {
    await open("/ia/tutor");
    await fireEvent.press(await screen.findByRole("button", { name: /Probabilidade condicional/ }));
    await waitFor(() => expect(view.getPathname()).toBe("/ia/tutor/c1"));
    expect(stack()).toEqual(["index", "tutor/index", "tutor/[id]"]);

    await fireEvent.press(await screen.findByRole("button", { name: "Apagar conversa" }));
    expect(deletes()).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Apagar conversa" })).toBeNull();

    await fireEvent.press(screen.getByRole("button", { name: "Confirmar exclusão" }));
    await waitFor(() => expect(view.getPathname()).toBe("/ia/tutor"));
    expect(deletes()).toHaveLength(1);
    expect(deletes()[0][0]).toBe("/ai/conversations/c1");
    // A conversa apagada saiu da pilha: Voltar nao cai nela e a lista ja nao a mostra.
    expect(stack()).toEqual(["index", "tutor/index"]);
    await waitFor(() => expect(screen.queryByText("Probabilidade condicional")).toBeNull());
    expect(await screen.findByText("Nenhuma conversa ainda")).toBeTruthy();
  });

  test("aberta direto (sem lista embaixo): depois de apagar chega na lista e Voltar vai ao hub", async () => {
    await open("/ia/tutor/c1");
    await fireEvent.press(await screen.findByRole("button", { name: "Apagar conversa" }));
    await fireEvent.press(screen.getByRole("button", { name: "Confirmar exclusão" }));
    await waitFor(() => expect(view.getPathname()).toBe("/ia/tutor"));
    expect(stack().at(-1)).toBe("tutor/index");
    expect(stack()).not.toContain("tutor/[id]");
    await fireEvent.press(await screen.findByRole("button", { name: "Voltar" }));
    await waitFor(() => expect(view.getPathname()).toBe("/ia"));
  });

  test("falha ao apagar mantem a conversa e mostra o erro", async () => {
    apiMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path === "/me") return me();
      if (path === "/ai/conversations/c1" && init?.method === "DELETE") throw new ApiError(500, "x");
      if (path === "/ai/conversations/c1") return { ...conversation(), messages: [] };
      if (path === "/ai/usage") return usage();
      if (path === "/ai/consent") return consent();
      if (path === "/enrollments") return ENROLLMENTS;
      if (path === "/settings") return {};
      if (path === "/learn/subjects") return [];
      return { items: [conversation()], next_cursor: null };
    });
    await open("/ia/tutor/c1");
    await fireEvent.press(await screen.findByRole("button", { name: "Apagar conversa" }));
    await fireEvent.press(screen.getByRole("button", { name: "Confirmar exclusão" }));
    expect(await screen.findByText(/Não foi possível concluir/)).toBeTruthy();
    expect(view.getPathname()).toBe("/ia/tutor/c1");
  });
});
