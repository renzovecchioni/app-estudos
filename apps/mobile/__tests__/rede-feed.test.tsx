import { act, fireEvent, screen, waitFor, within } from "@testing-library/react-native";

import SalvosScreen from "@/app/(tabs)/rede/salvos";
import RedeScreen from "@/app/(tabs)/rede/index";
import { ApiError, api } from "@/api/client";
import type { FeedPage, Me, PersonOut, PostOut } from "@/api/types";
import { postHref, profileHref, requestsHref, searchHref } from "@/features/rede/routes";

import { focusScreen, renderScreen, router } from "./helpers/render";

jest.mock("expo-router", () => ({
  useRouter: () => require("./helpers/render").router,
  useLocalSearchParams: () => ({}),
  useFocusEffect: (effect: () => void) => require("./helpers/render").useFocusEffect(effect),
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;

const author = { id: "u2", username: "bia", display_name: "Bia Lima", avatar_file_id: null };
const post = (id: string, over: Partial<PostOut> = {}): PostOut => ({
  id,
  author,
  kind: "text",
  title: `Titulo ${id}`,
  body: `Corpo ${id}`,
  visibility: "public",
  audience: "public",
  subject: null,
  topic: null,
  attachments: [],
  question: null,
  achievement: null,
  support_count: 0,
  comment_count: 0,
  answer_count: 0,
  supported_by_me: false,
  saved_by_me: false,
  status: "visible",
  created_at: "2026-12-23T10:00:00Z",
  ...over,
});
const page = (ids: string[], next: Partial<FeedPage> = {}): FeedPage => ({
  items: ids.map((id) => post(id)),
  next_cursor: null,
  next_page: null,
  ...next,
});
const me = (over: Partial<Me> = {}): Me => ({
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
  ...over,
});

type Server = {
  me?: Me;
  requests?: PersonOut[];
  /** Resposta por caminho exato; função/valor/erro. */
  routes: Record<string, unknown | (() => unknown)>;
};

function serve(server: Server) {
  apiMock.mockImplementation(async (path: string) => {
    if (path === "/me") return server.me ?? me();
    if (path === "/follow-requests") return server.requests ?? [];
    if (path in server.routes) {
      const r = server.routes[path];
      const value = typeof r === "function" ? (r as () => unknown)() : r;
      if (value instanceof Error) throw value;
      return value;
    }
    throw new ApiError(404, "Nao encontrado");
  });
}

const PRIVATE_TEXT = "Seu perfil é privado. Para publicar, deixe-o público ou só para seguidores.";

const feedCalls = () => apiMock.mock.calls.map(([p]) => String(p)).filter((p) => p.startsWith("/feed"));

let consoleError: jest.SpyInstance;
beforeEach(() => {
  apiMock.mockReset();
  router.push.mockReset();
  consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  const dup = consoleError.mock.calls.filter((c) => /same key|unique "key"/i.test(String(c[0]) + String(c[1])));
  consoleError.mockRestore();
  expect(dup).toHaveLength(0);
});

// --- feed -------------------------------------------------------------------------------------

describe("Rede: feed", () => {
  test("lista as publicações de Para você e não mostra Em construção", async () => {
    serve({ routes: { "/feed?tab=for_you&page=0": page(["p1", "p2"]) } });
    await renderScreen(<RedeScreen />);
    expect(await screen.findByText("Titulo p1")).toBeTruthy();
    expect(screen.getByText("Titulo p2")).toBeTruthy();
    expect(screen.queryByText("Em construção")).toBeNull();
    expect(screen.getByRole("header", { name: "Rede" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Para você", selected: true })).toBeTruthy();
  });

  test("mostra um indicador acessível enquanto carrega", async () => {
    serve({ routes: { "/feed?tab=for_you&page=0": () => new Promise(() => {}) } });
    await renderScreen(<RedeScreen />);
    expect(await screen.findByLabelText("Carregando publicações")).toBeTruthy();
  });

  test("trocar para Seguindo pede tab=following", async () => {
    serve({
      routes: {
        "/feed?tab=for_you&page=0": page(["p1"]),
        "/feed?tab=following": page(["f1"]),
      },
    });
    await renderScreen(<RedeScreen />);
    await screen.findByText("Titulo p1");
    await fireEvent.press(screen.getByRole("tab", { name: "Seguindo" }));
    expect(await screen.findByText("Titulo f1")).toBeTruthy();
    expect(screen.queryByText("Titulo p1")).toBeNull();
    expect(feedCalls()).toContain("/feed?tab=following");
    expect(screen.getByRole("tab", { name: "Seguindo", selected: true })).toBeTruthy();
  });

  test("Carregar mais usa a próxima page em Para você e some no fim", async () => {
    serve({
      routes: {
        "/feed?tab=for_you&page=0": page(["p1"], { next_page: 1 }),
        "/feed?tab=for_you&page=1": page(["p2"]),
      },
    });
    await renderScreen(<RedeScreen />);
    await screen.findByText("Titulo p1");
    await fireEvent.press(screen.getByRole("button", { name: "Carregar mais" }));
    expect(await screen.findByText("Titulo p2")).toBeTruthy();
    expect(feedCalls()).toContain("/feed?tab=for_you&page=1");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Carregar mais" })).toBeNull());
  });

  test("Carregar mais usa o cursor em Seguindo", async () => {
    serve({
      routes: {
        "/feed?tab=for_you&page=0": page([]),
        "/feed?tab=following": page(["f1"], { next_cursor: "c 1" }),
        "/feed?tab=following&cursor=c%201": page(["f2"]),
      },
    });
    await renderScreen(<RedeScreen />);
    await fireEvent.press(await screen.findByRole("tab", { name: "Seguindo" }));
    await screen.findByText("Titulo f1");
    await fireEvent.press(screen.getByRole("button", { name: "Carregar mais" }));
    expect(await screen.findByText("Titulo f2")).toBeTruthy();
  });

  test("o botão fica desabilitado e diz Carregando… enquanto busca a próxima página", async () => {
    let release: (v: FeedPage) => void = () => {};
    serve({
      routes: {
        "/feed?tab=for_you&page=0": page(["p1"], { next_page: 1 }),
        "/feed?tab=for_you&page=1": () => new Promise<FeedPage>((r) => (release = r)),
      },
    });
    await renderScreen(<RedeScreen />);
    await screen.findByText("Titulo p1");
    // sem await: a página seguinte fica pendente de propósito e o `act` esperaria por ela
    void fireEvent.press(screen.getByRole("button", { name: "Carregar mais" }));
    const busy = await screen.findByRole("button", { name: "Carregando…" });
    expect(busy.props.accessibilityState.disabled).toBe(true);
    await act(async () => release(page(["p2"])));
    expect(await screen.findByText("Titulo p2")).toBeTruthy();
  });

  test("post repetido entre páginas aparece uma vez só, sem chave duplicada", async () => {
    serve({
      routes: {
        "/feed?tab=for_you&page=0": page(["p1", "p2"], { next_page: 1 }),
        "/feed?tab=for_you&page=1": page(["p2", "p3"]),
      },
    });
    await renderScreen(<RedeScreen />);
    await screen.findByText("Titulo p1");
    await fireEvent.press(screen.getByRole("button", { name: "Carregar mais" }));
    await screen.findByText("Titulo p3");
    expect(screen.getAllByText("Titulo p2")).toHaveLength(1);
  });

  test("pull-to-refresh relê o feed", async () => {
    serve({ routes: { "/feed?tab=for_you&page=0": page(["p1"]) } });
    await renderScreen(<RedeScreen />);
    await screen.findByText("Titulo p1");
    const list = screen.getByTestId("rede-lista");
    await act(async () => {
      await list.props.refreshControl.props.onRefresh();
    });
    expect(feedCalls().filter((p) => p === "/feed?tab=for_you&page=0")).toHaveLength(2);
  });

  test("toque no cartão abre a publicação e toque no autor abre o perfil", async () => {
    serve({ routes: { "/feed?tab=for_you&page=0": page(["p1"]) } });
    await renderScreen(<RedeScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: /Abrir publicação de Bia Lima/ }));
    expect(router.push).toHaveBeenLastCalledWith(postHref("p1"));
    await fireEvent.press(screen.getByRole("button", { name: "Ver perfil de Bia Lima" }));
    expect(router.push).toHaveBeenLastCalledWith(profileHref("bia"));
  });

  test("autor sem username não abre perfil", async () => {
    const noName = post("p1", { author: { ...author, username: null } });
    serve({ routes: { "/feed?tab=for_you&page=0": { ...page([]), items: [noName] } } });
    await renderScreen(<RedeScreen />);
    await screen.findByText("Titulo p1");
    expect(screen.queryByRole("button", { name: /Ver perfil/ })).toBeNull();
  });

  test("a busca, os salvos e os pedidos abrem as telas certas", async () => {
    serve({
      requests: [{ id: "u9", username: "caio", display_name: "Caio" }, { id: "u8", username: "dani", display_name: null }],
      routes: { "/feed?tab=for_you&page=0": page(["p1"]) },
    });
    await renderScreen(<RedeScreen />);
    await screen.findByText("Titulo p1");
    await fireEvent.press(screen.getByRole("button", { name: "Buscar" }));
    expect(router.push).toHaveBeenLastCalledWith(searchHref());
    await fireEvent.press(screen.getByRole("button", { name: "Salvos" }));
    expect(router.push).toHaveBeenLastCalledWith("/rede/salvos");
    await fireEvent.press(await screen.findByRole("button", { name: "Pedidos (2)" }));
    expect(router.push).toHaveBeenLastCalledWith(requestsHref());
  });

  test("com a Rede aberta, um pedido novo aparece no atalho ao voltar ao foco e some ao zerar", async () => {
    const server: Server = { requests: [], routes: { "/feed?tab=for_you&page=0": page(["p1"]) } };
    serve(server);
    await renderScreen(<RedeScreen />);
    await screen.findByText("Titulo p1");
    await waitFor(() => expect(apiMock.mock.calls.some(([p]) => p === "/follow-requests")).toBe(true));
    expect(screen.queryByRole("button", { name: /Pedidos/ })).toBeNull();

    server.requests = [{ id: "u9", username: "caio", display_name: "Caio" }];
    await focusScreen();
    expect(await screen.findByRole("button", { name: "Pedidos (1)" })).toBeTruthy();

    server.requests = [];
    await focusScreen();
    await waitFor(() => expect(screen.queryByRole("button", { name: /Pedidos/ })).toBeNull());
  });

  test("sem pedidos de seguir pendentes não há atalho Pedidos", async () => {
    serve({ requests: [], routes: { "/feed?tab=for_you&page=0": page(["p1"]) } });
    await renderScreen(<RedeScreen />);
    await screen.findByText("Titulo p1");
    await waitFor(() => expect(apiMock.mock.calls.some(([p]) => p === "/follow-requests")).toBe(true));
    await act(async () => {});
    expect(screen.queryByRole("button", { name: /Pedidos/ })).toBeNull();
  });
});

// --- botão de publicar e aviso -----------------------------------------------------------------

describe("Rede: publicar", () => {
  test("adulto com username vê o botão Nova publicação e ele abre /rede/novo", async () => {
    serve({ routes: { "/feed?tab=for_you&page=0": page(["p1"]) } });
    await renderScreen(<RedeScreen />);
    const fab = await screen.findByRole("button", { name: "Nova publicação" });
    await fireEvent.press(fab);
    expect(router.push).toHaveBeenLastCalledWith("/rede/novo");
    expect(screen.queryByText(/Editar perfil/)).toBeNull();
  });

  test("menor restrito não vê o botão e vê o aviso, mas lê o feed", async () => {
    serve({
      me: me({ is_restricted_minor: true, birth_date: "2014-01-01" }),
      routes: { "/feed?tab=for_you&page=0": page(["p1"]) },
    });
    await renderScreen(<RedeScreen />);
    expect(await screen.findByText("Titulo p1")).toBeTruthy();
    expect(await screen.findByText(/18 anos ou mais/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Nova publicação" })).toBeNull();
  });

  test("perfil privado de adulto não publica: sem botão", async () => {
    serve({ me: me({ profile_visibility: "private" }), routes: { "/feed?tab=for_you&page=0": page(["p1"]) } });
    await renderScreen(<RedeScreen />);
    await screen.findByText("Titulo p1");
    await waitFor(() => expect(apiMock.mock.calls.some(([p]) => p === "/me")).toBe(true));
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Nova publicação" })).toBeNull();
  });
});

describe("Rede: aviso de perfil privado", () => {
  test("adulto com perfil privado e feed com posts vê o aviso e o botão leva a Editar perfil", async () => {
    serve({ me: me({ profile_visibility: "private" }), routes: { "/feed?tab=for_you&page=0": page(["p1"]) } });
    await renderScreen(<RedeScreen />);
    await screen.findByText("Titulo p1");
    expect(await screen.findByText(PRIVATE_TEXT)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Editar perfil" }));
    expect(router.push).toHaveBeenLastCalledWith("/voce/editar-perfil");
    expect(screen.queryByRole("button", { name: "Nova publicação" })).toBeNull();
  });

  test("adulto com perfil público não vê o aviso", async () => {
    serve({ routes: { "/feed?tab=for_you&page=0": page(["p1"]) } });
    await renderScreen(<RedeScreen />);
    await screen.findByText("Titulo p1");
    await screen.findByRole("button", { name: "Nova publicação" });
    expect(screen.queryByText(PRIVATE_TEXT)).toBeNull();
    expect(screen.queryByRole("button", { name: "Editar perfil" })).toBeNull();
  });

  test("menor restrito vê só o aviso de restrição, não o de perfil privado", async () => {
    serve({
      me: me({ is_restricted_minor: true, birth_date: "2014-01-01", profile_visibility: "private" }),
      routes: { "/feed?tab=for_you&page=0": page(["p1"]) },
    });
    await renderScreen(<RedeScreen />);
    await screen.findByText(/18 anos ou mais/);
    expect(screen.queryByText(PRIVATE_TEXT)).toBeNull();
    expect(screen.getAllByRole("button", { name: "Editar perfil" })).toHaveLength(1);
  });
});

describe("Rede: erro com a lista já cheia", () => {
  test("página 2 que falha mostra a mensagem certa, mantém os cartões e Tentar de novo refaz", async () => {
    let failure: Error | null = new ApiError(429, "Muitas requisicoes");
    serve({
      routes: {
        "/feed?tab=for_you&page=0": page(["p1"], { next_page: 1 }),
        "/feed?tab=for_you&page=1": () => (failure ? failure : page(["p2"])),
      },
    });
    await renderScreen(<RedeScreen />);
    await screen.findByText("Titulo p1");
    await fireEvent.press(screen.getByRole("button", { name: "Carregar mais" }));
    expect(await screen.findByText("Muitas tentativas. Aguarde um instante e tente de novo.")).toBeTruthy();
    expect(screen.getByText("Titulo p1")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Carregar mais" })).toBeNull();

    // falha genérica na nova tentativa: mensagem genérica
    failure = new ApiError(403, "Sem permissao");
    await fireEvent.press(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Não foi possível carregar. Tente de novo.")).toBeTruthy();
    expect(screen.queryByText(/Muitas tentativas/)).toBeNull();

    failure = null;
    await fireEvent.press(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Titulo p2")).toBeTruthy();
    expect(screen.queryByText("Não foi possível carregar. Tente de novo.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
    expect(feedCalls().filter((p) => p === "/feed?tab=for_you&page=1")).toHaveLength(3);
    expect(feedCalls().filter((p) => p === "/feed?tab=for_you&page=0")).toHaveLength(1);
  });

  test("refresh que falha com a lista cheia mostra a mensagem e Tentar de novo relê o feed", async () => {
    let failure: Error | null = null;
    serve({
      routes: { "/feed?tab=for_you&page=0": () => (failure ? failure : page(["p1"])) },
    });
    await renderScreen(<RedeScreen />);
    await screen.findByText("Titulo p1");
    failure = new ApiError(403, "Sem permissao");
    await act(async () => {
      await screen.getByTestId("rede-lista").props.refreshControl.props.onRefresh();
    });
    expect(await screen.findByText("Não foi possível carregar. Tente de novo.")).toBeTruthy();
    expect(screen.getByText("Titulo p1")).toBeTruthy();
    failure = null;
    await fireEvent.press(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(screen.queryByText("Não foi possível carregar. Tente de novo.")).toBeNull());
    expect(feedCalls().filter((p) => p === "/feed?tab=for_you&page=0")).toHaveLength(3);
  });
});

// --- vazios e erros ----------------------------------------------------------------------------

describe("Rede: vazios e erros", () => {
  test("Para você vazio convida a publicar quando pode", async () => {
    serve({ routes: { "/feed?tab=for_you&page=0": page([]) } });
    await renderScreen(<RedeScreen />);
    expect(await screen.findByText("Ainda não há publicações")).toBeTruthy();
    expect(await screen.findByText("Seja o primeiro a publicar.")).toBeTruthy();
  });

  test("Para você vazio mostra o que falta quando não pode publicar", async () => {
    serve({
      me: me({ username: null }),
      routes: { "/feed?tab=for_you&page=0": page([]) },
    });
    await renderScreen(<RedeScreen />);
    // o texto do que falta aparece no aviso e no vazio
    expect(await screen.findAllByText(/escolha um nome de usuário/)).toHaveLength(2);
    expect(screen.queryByText("Seja o primeiro a publicar.")).toBeNull();
  });

  test("Para você vazio com perfil privado explica o motivo", async () => {
    serve({
      me: me({ profile_visibility: "private" }),
      routes: { "/feed?tab=for_you&page=0": page([]) },
    });
    await renderScreen(<RedeScreen />);
    // o mesmo texto aparece no aviso do cabeçalho e no vazio
    expect(await screen.findAllByText(PRIVATE_TEXT)).toHaveLength(2);
    expect(screen.queryByText("Seja o primeiro a publicar.")).toBeNull();
  });

  test("Seguindo vazio orienta a buscar pessoas e o botão abre a busca", async () => {
    serve({
      routes: { "/feed?tab=for_you&page=0": page(["p1"]), "/feed?tab=following": page([]) },
    });
    await renderScreen(<RedeScreen />);
    await screen.findByText("Titulo p1");
    await fireEvent.press(screen.getByRole("tab", { name: "Seguindo" }));
    expect(
      await screen.findByText("Siga pessoas pela busca para ver as publicações delas aqui"),
    ).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Buscar pessoas" }));
    expect(router.push).toHaveBeenLastCalledWith(searchHref());
  });

  test("erro em Para você mostra mensagem em português e Tentar de novo relê", async () => {
    let fail = true;
    serve({
      routes: {
        "/feed?tab=for_you&page=0": () => (fail ? new ApiError(403, "Voce nao pode ver isto") : page(["p1"])),
      },
    });
    await renderScreen(<RedeScreen />);
    expect(await screen.findByText("Não foi possível carregar. Tente de novo.")).toBeTruthy();
    expect(screen.queryByText(/Voce nao pode/)).toBeNull();
    // o cabeçalho continua: dá para trocar de aba
    expect(screen.getByRole("tab", { name: "Seguindo" })).toBeTruthy();
    fail = false;
    await fireEvent.press(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Titulo p1")).toBeTruthy();
  });

  test("erro 429 mostra a mensagem de espera", async () => {
    serve({ routes: { "/feed?tab=for_you&page=0": new ApiError(429, "Muitas requisicoes") } });
    await renderScreen(<RedeScreen />);
    expect(
      await screen.findByText("Muitas tentativas. Aguarde um instante e tente de novo."),
    ).toBeTruthy();
  });

  test("erro em Seguindo tem Tentar de novo", async () => {
    serve({
      routes: {
        "/feed?tab=for_you&page=0": page(["p1"]),
        "/feed?tab=following": new ApiError(403, "Sem permissao"),
      },
    });
    await renderScreen(<RedeScreen />);
    await screen.findByText("Titulo p1");
    await fireEvent.press(screen.getByRole("tab", { name: "Seguindo" }));
    expect(await screen.findByText("Não foi possível carregar. Tente de novo.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
  });
});

// --- salvos ------------------------------------------------------------------------------------

describe("Rede: salvos", () => {
  test("lista as publicações salvas e carrega mais por cursor", async () => {
    serve({
      routes: {
        "/saved-posts": { items: [post("s1")], next_cursor: "k1" },
        "/saved-posts?cursor=k1": { items: [post("s2")], next_cursor: null },
      },
    });
    await renderScreen(<SalvosScreen />);
    expect(await screen.findByText("Titulo s1")).toBeTruthy();
    expect(screen.getByRole("header", { name: "Salvos" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Carregar mais" }));
    expect(await screen.findByText("Titulo s2")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: /Abrir publicação de Bia Lima: Titulo s1/ }));
    expect(router.push).toHaveBeenLastCalledWith(postHref("s1"));
  });

  test("vazio e voltar", async () => {
    serve({ routes: { "/saved-posts": { items: [], next_cursor: null } } });
    await renderScreen(<SalvosScreen />);
    expect(await screen.findByText("Você ainda não salvou nenhuma publicação.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Voltar" }));
    expect(router.back).toHaveBeenCalled();
  });

  test("erro com Tentar de novo", async () => {
    let fail = true;
    serve({
      routes: { "/saved-posts": () => (fail ? new ApiError(403, "Sem permissao") : { items: [post("s1")], next_cursor: null }) },
    });
    await renderScreen(<SalvosScreen />);
    expect(await screen.findByText("Não foi possível carregar. Tente de novo.")).toBeTruthy();
    fail = false;
    await fireEvent.press(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Titulo s1")).toBeTruthy();
  });
});

// within é usado para garantir que o cabeçalho tem os atalhos dentro da lista
test("os atalhos ficam dentro da lista rolável", async () => {
  serve({ routes: { "/feed?tab=for_you&page=0": page(["p1"]) } });
  await renderScreen(<RedeScreen />);
  await screen.findByText("Titulo p1");
  const list = screen.getByTestId("rede-lista");
  expect(within(list).getByRole("button", { name: "Salvos" })).toBeTruthy();
});
