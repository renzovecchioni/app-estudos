import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, waitFor } from "@testing-library/react-native";
import { Slot } from "expo-router";
import { renderRouter, screen } from "expo-router/testing-library";

import { ApiError, api } from "@/api/client";
import type { PostIn } from "@/api/types";
import * as TabsLayout from "@/app/(tabs)/_layout";
import * as IaLayout from "@/app/(tabs)/ia/_layout";
import TutorChatScreen from "@/app/(tabs)/ia/tutor/[id]";
import * as RedeLayout from "@/app/(tabs)/rede/_layout";
import NovoScreen from "@/app/(tabs)/rede/novo";
import { ThemeProvider } from "@/ui/theme";

import { consent, conversation, me as makeMe, tutorMessage, usage } from "./helpers/ai";

// A árvore REAL do roteador, como em `navegacao-entre-abas`: o defeito que este teste guarda (a aba da
// Rede presa no compositor aberto pela IA) só existe no estado de navegação de verdade.
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/lib/reminders", () => ({ remindersSupported: false, syncReminder: jest.fn() }));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;

const ANSWER = "A lei de Snell relaciona os ângulos de incidência e de refração.";
const messages = () => [
  tutorMessage({ id: "u1", role: "user", content: "Explique Snell" }),
  tutorMessage({ id: "a1", role: "assistant", content: ANSWER, ai_generated: true }),
];

let client: QueryClient;
let profile: ReturnType<typeof makeMe>;

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  profile = makeMe({ profile_visibility: "public" });
  apiMock.mockReset().mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? "GET";
    if (path === "/me") return profile;
    if (path === "/enrollments") return [{ subject_id: "s1", daily_minutes: 20 }];
    if (path === "/settings") return {};
    if (path === "/ai/usage") return usage();
    if (path === "/ai/consent") return consent();
    if (path === "/learn/subjects") return [];
    if (path.startsWith("/communities?")) return { items: [], pending: [], next_cursor: null };
    if (path === "/ai/conversations/c1") return { ...conversation({ message_count: 2 }), messages: messages() };
    if (path === "/posts" && method === "POST") {
      return { id: "p1", author: { id: "u1", username: "ana", display_name: "Ana", avatar_file_id: null }, kind: "text" };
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
  "(tabs)/ia/tutor/index": Empty,
  "(tabs)/ia/tutor/[id]": TutorChatScreen,
  "(tabs)/rede/_layout": RedeLayout,
  "(tabs)/rede/index": Empty,
  "(tabs)/rede/novo": NovoScreen,
  "(tabs)/comunidades/index": Empty,
  "(tabs)/aprender/index": Empty,
  "(tabs)/voce/index": Empty,
};

/** As telas empilhadas na aba indicada, de baixo para cima. */
function stack(tab: string): string[] {
  type State = { routes: { name: string; state?: State }[] };
  const find = (state?: State): State | undefined =>
    state?.routes.map((r) => (r.name === tab ? r.state : find(r.state))).find(Boolean);
  return find(view.getRouterState() as State)!.routes.map((r) => r.name);
}
const posts = () =>
  apiMock.mock.calls.filter(([p, i]) => p === "/posts" && i?.method === "POST").map(([, i]) => i.body as PostIn);

describe("compartilhar a resposta da IA na Rede", () => {
  test("abre o compositor da Rede (outra aba) preenchido, com a Rede ancorada na lista, e publica com ai_message_id", async () => {
    await open("/ia/tutor/c1");
    await fireEvent.press(await screen.findByRole("button", { name: "Compartilhar na Rede" }));
    await waitFor(() => expect(view.getPathname()).toBe("/rede/novo"));

    // `withAnchor` + `unstable_settings` da Rede: a lista fica embaixo do compositor. Sem os dois a aba
    // fica presa nele (so `novo` na pilha) e Voltar nao leva a lugar nenhum.
    expect(stack("rede")).toEqual(["index", "novo"]);

    // O texto da resposta ja esta no campo e o aviso de IA explica a marca.
    const body = await screen.findByLabelText("Texto da publicação");
    expect(body.props.value).toBe(ANSWER);
    expect(screen.getByText(/será publicada com o aviso/)).toBeTruthy();

    await fireEvent.changeText(body, `${ANSWER} Revisei e concordo.`);
    await fireEvent.press(screen.getByLabelText("Publicar"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toMatchObject({
      kind: "text",
      body: `${ANSWER} Revisei e concordo.`,
      ai_message_id: "a1",
      visibility: "public",
    });
    // A marca de IA vem do servidor: o app nunca manda `ai_generated`.
    expect(posts()[0]).not.toHaveProperty("ai_generated");
  });

  test("Voltar do compositor leva a lista da Rede, nao de volta a aba de origem presa", async () => {
    await open("/ia/tutor/c1");
    await fireEvent.press(await screen.findByRole("button", { name: "Compartilhar na Rede" }));
    await waitFor(() => expect(view.getPathname()).toBe("/rede/novo"));
    await fireEvent.press(await screen.findByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(view.getPathname()).toBe("/rede"));
    expect(stack("rede")).toEqual(["index"]);
  });

  test("abrir o compositor sem passar pela IA continua igual: sem texto e sem ai_message_id", async () => {
    await open("/rede/novo");
    const body = await screen.findByLabelText("Texto da publicação");
    expect(body.props.value).toBe("");
    expect(screen.queryByText(/será publicada com o aviso/)).toBeNull();
    await fireEvent.changeText(body, "Oi, pessoal");
    await fireEvent.press(screen.getByLabelText("Publicar"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).not.toHaveProperty("ai_message_id");
  });

  test("id de resposta sem o texto guardado (pagina recarregada) abre o compositor vazio e sem a marca", async () => {
    await open("/rede/novo?aiMessageId=fantasma");
    const body = await screen.findByLabelText("Texto da publicação");
    expect(body.props.value).toBe("");
    await fireEvent.changeText(body, "texto meu");
    await fireEvent.press(screen.getByLabelText("Publicar"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).not.toHaveProperty("ai_message_id");
  });
});
