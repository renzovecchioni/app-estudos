import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, waitFor } from "@testing-library/react-native";
import { Slot, router } from "expo-router";
import { renderRouter, screen } from "expo-router/testing-library";

import { ApiError, api } from "@/api/client";
import * as TabsLayout from "@/app/(tabs)/_layout";
import * as ComunidadesLayout from "@/app/(tabs)/comunidades/_layout";
import ConfigurarScreen from "@/app/(tabs)/comunidades/[id]/configurar";
import ComunidadeScreen from "@/app/(tabs)/comunidades/[id]/index";
import ComunidadesScreen from "@/app/(tabs)/comunidades/index";
import * as RedeLayout from "@/app/(tabs)/rede/_layout";
import BuscaScreen from "@/app/(tabs)/rede/busca";
import { CommunityBadge } from "@/features/rede/CommunityBadge";
import { ThemeProvider } from "@/ui/theme";

// A árvore REAL do roteador: nada de `router.push` falso. O defeito que estes testes guardam (a aba
// presa na comunidade aberta pela Rede) só existe no estado de navegação de verdade.
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/lib/reminders", () => ({ remindersSupported: false, syncReminder: jest.fn() }));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;

const me = {
  id: "u1",
  email: "ana@x.com",
  birth_date: "2000-01-01",
  username: "ana",
  display_name: "Ana",
  bio: null,
  timezone: "America/Sao_Paulo",
  profile_visibility: "public",
  avatar_file_id: null,
  interests: [],
  is_restricted_minor: false,
};
const community = {
  id: "k1",
  name: "ENEM 2027",
  description: null,
  category: "enem",
  visibility: "public",
  join_policy: "open",
  image_file_id: null,
  member_count: 12,
  my_role: "admin",
  my_status: "active",
};

let gone: boolean;
let client: QueryClient;

beforeEach(() => {
  gone = false;
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  apiMock.mockReset().mockImplementation(async (path: string, init?: { method?: string }) => {
    const method = init?.method ?? "GET";
    if (path === "/me") return me;
    if (path === "/enrollments") return [{ subject_id: "s1", daily_minutes: 20 }];
    if (path.startsWith("/communities?scope=mine")) return { items: gone ? [] : [community], pending: [], next_cursor: null };
    if (path === "/invitations") return [];
    if (path.startsWith("/search?")) {
      const communities = [{ id: "k1", name: "ENEM 2027", category: "enem", member_count: 12 }];
      return { users: [], posts: [], subjects: [], topics: [], questions: [], communities };
    }
    if (method === "DELETE") {
      gone = true;
      return { status: "none", role: null };
    }
    if (gone) throw new ApiError(404, "Comunidade nao encontrada");
    if (path === "/communities/k1") return { ...community, channels: [] };
    if (/^\/communities\/k1\/(channels|requests|bans)$/.test(path)) return [];
    if (path.startsWith("/communities/k1/")) return { items: [], next_cursor: null };
    if (path === "/settings") return {};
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
  "(tabs)/rede/_layout": RedeLayout,
  "(tabs)/rede/index": () => <CommunityBadge community={{ id: "k1", name: "ENEM 2027" }} />,
  "(tabs)/rede/busca": BuscaScreen,
  "(tabs)/comunidades/_layout": ComunidadesLayout,
  "(tabs)/comunidades/index": ComunidadesScreen,
  "(tabs)/comunidades/[id]/index": ComunidadeScreen,
  "(tabs)/comunidades/[id]/configurar": ConfigurarScreen,
  "(tabs)/aprender/index": Empty,
  "(tabs)/ia/index": Empty,
  "(tabs)/voce/index": Empty,
};

/** Só a lista tem o botão flutuante de criar. */
const onList = async () => {
  await waitFor(() => expect(view.getPathname()).toBe("/comunidades"));
  expect(await screen.findByLabelText("Criar")).toBeTruthy();
};
/** As telas empilhadas na aba Comunidades, de baixo para cima. */
function stack(): string[] {
  type State = { routes: { name: string; state?: State }[] };
  const find = (state?: State): State | undefined =>
    state?.routes.map((r) => (r.name === "comunidades" ? r.state : find(r.state))).find(Boolean);
  return find(view.getRouterState() as State)!.routes.map((r) => r.name);
}
const press = (label: string) => fireEvent.press(screen.getByLabelText(label));

test("comunidade aberta pelo selo de um post: Voltar mostra a lista da aba Comunidades", async () => {
  await open("/rede");
  await fireEvent.press(await screen.findByLabelText("Abrir comunidade ENEM 2027"));
  await waitFor(() => expect(view.getPathname()).toBe("/comunidades/k1"));
  expect(stack()).toEqual(["index", "[id]/index"]);
  await press("Voltar");
  await onList();
});

test("comunidade aberta pela busca: Voltar mostra a lista da aba Comunidades", async () => {
  await open("/rede/busca");
  await fireEvent.press(await screen.findByRole("tab", { name: "Comunidades" }));
  await fireEvent.changeText(screen.getByLabelText("Buscar na Rede"), "enem");
  await fireEvent.press(await screen.findByRole("button", { name: /ENEM 2027/ }, { timeout: 3000 }));
  await waitFor(() => expect(view.getPathname()).toBe("/comunidades/k1"));
  expect(stack()).toEqual(["index", "[id]/index"]);
  await press("Voltar");
  await onList();
});

describe("depois de sair ou apagar não sobra a comunidade embaixo da lista", () => {
  async function openAdmin() {
    await open("/comunidades");
    await screen.findByLabelText("Criar");
    await act(async () => router.push("/comunidades/k1"));
    await fireEvent.press(await screen.findByLabelText("Configurar"));
    await waitFor(() => expect(view.getPathname()).toBe("/comunidades/k1/configurar"));
  }

  test("sair", async () => {
    await openAdmin();
    await fireEvent.press(await screen.findByLabelText("Sair da comunidade"));
    await press("Confirmar saída");
    await onList();
    expect(stack()).toEqual(["index"]);
  });

  test("apagar", async () => {
    await openAdmin();
    await fireEvent.press(await screen.findByLabelText("Apagar comunidade"));
    await fireEvent.changeText(screen.getAllByLabelText("Nome da comunidade").at(-1)!, "ENEM 2027");
    await press("Apagar para sempre");
    await onList();
    expect(stack()).toEqual(["index"]);
  });
});
