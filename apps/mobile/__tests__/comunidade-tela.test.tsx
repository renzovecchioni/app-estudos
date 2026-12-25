import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";

import ComunidadeScreen from "@/app/(tabs)/comunidades/[id]/index";
import MembrosScreen from "@/app/(tabs)/comunidades/[id]/membros";
import { ApiError, api } from "@/api/client";
import { communityKeys } from "@/api/communities";
import type { ChannelOut, CommunityOut, Me, MemberOut } from "@/api/types";
import { adminHref, channelHref, membersHref } from "@/features/comunidades/routes";
import { darkColors } from "@/ui/theme";

import { focusScreen, renderScreen } from "./helpers/render";

const mockRouter = { replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
const mockParams = { id: "k1" };
jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void) => require("./helpers/render").useFocusEffect(effect),
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;
const SCRIPT = "<script>alert(1)</script>";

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
const adult = me();
const minor = me({ birth_date: "2012-01-01", is_restricted_minor: true });
const noUsername = me({ username: null });

const community = (over: Partial<CommunityOut> = {}): CommunityOut => ({
  id: "k1",
  name: "ENEM 2027",
  description: "Estudo diário",
  category: "enem",
  visibility: "public",
  join_policy: "open",
  image_file_id: null,
  member_count: 12,
  my_role: null,
  my_status: null,
  ...over,
});
const asMember = (role: "admin" | "moderator" | "member", over: Partial<CommunityOut> = {}) =>
  community({ my_role: role, my_status: "active", ...over });
const channel = (over: Partial<ChannelOut> = {}): ChannelOut => ({
  id: "c1",
  name: "geral",
  topic: "Avisos e dúvidas",
  visibility: "public",
  ...over,
});
const member = (over: Partial<MemberOut> = {}): MemberOut => ({
  id: "u2",
  username: "bia",
  display_name: "Bia Lima",
  avatar_file_id: null,
  role: "member",
  joined_at: "2026-12-20T10:00:00Z",
  ...over,
});

type World = {
  me: Me;
  detail: CommunityOut;
  channels: ChannelOut[];
  /** Páginas de membros; a chave da próxima é `p<n>`. */
  pages: MemberOut[][];
  /** Erro por "MÉTODO caminho". */
  fail: Record<string, Error>;
  notFound: boolean;
};

let world: World;

/** Um servidor falso com estado: entrar, pedir e sair mudam o vínculo que o detalhe devolve. */
function serve(over: Partial<World> = {}) {
  world = {
    me: adult,
    detail: community(),
    channels: [channel()],
    pages: [[member()]],
    fail: {},
    notFound: false,
    ...over,
  };
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? "GET";
    const failure = world.fail[`${method} ${path}`];
    if (failure) throw failure;
    if (path === "/me") return world.me;
    if (path === "/communities/k1" && method === "GET") {
      if (world.notFound) throw new ApiError(404, "Comunidade nao encontrada");
      return { ...world.detail, channels: world.channels };
    }
    if (path === "/communities/k1/channels") {
      if (world.notFound) throw new ApiError(404, "Comunidade nao encontrada");
      return world.channels;
    }
    if (path.startsWith("/communities/k1/members") && method === "GET") {
      if (world.notFound) throw new ApiError(404, "Comunidade nao encontrada");
      const cursor = /cursor=(p\d+)/.exec(path)?.[1];
      const index = cursor ? Number(cursor.slice(1)) : 0;
      return { items: world.pages[index], next_cursor: index + 1 < world.pages.length ? `p${index + 1}` : null };
    }
    if (path === "/communities/k1/join" && method === "POST") {
      const pending = world.detail.join_policy === "approval";
      world.detail = pending
        ? { ...world.detail, my_status: "pending" }
        : { ...world.detail, my_status: "active", my_role: "member", member_count: world.detail.member_count + 1 };
      return { status: world.detail.my_status, role: world.detail.my_role };
    }
    if (path === "/communities/k1/membership" && method === "DELETE") {
      world.detail = { ...world.detail, my_status: null, my_role: null };
      // Depois de sair, uma privada deixa de existir para quem saiu.
      if (world.detail.visibility === "private") world.notFound = true;
      return { status: "none", role: null };
    }
    if (path.startsWith("/communities/k1/members/") && method === "PUT") return { status: "active", role: "moderator" };
    if (path.startsWith("/communities/k1/members/") && method === "DELETE") return { status: "none", role: null };
    if (path.startsWith("/communities/k1/bans/") && method === "PUT") return { status: "banned", role: null };
    throw new Error(`rota inesperada ${method} ${path}`);
  });
}

const calls = (method: string, path: string) =>
  apiMock.mock.calls.filter(([p, i]) => p === path && (i?.method ?? "GET") === method);
const press = (label: string) => fireEvent.press(screen.getByRole("button", { name: label }));
const has = (label: string) => screen.queryByRole("button", { name: label }) !== null;
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });

/** Renderiza e deixa terminar as leituras iniciais dentro do `act`. */
async function show(ui = <ComunidadeScreen />, opts?: Parameters<typeof renderScreen>[1]) {
  const view = await renderScreen(ui, opts);
  await settle();
  return view;
}

beforeEach(() => {
  apiMock.mockReset();
  Object.values(mockRouter).forEach((fn) => fn.mockClear());
  mockParams.id = "k1";
});

// --- a comunidade: cabeçalho e botão de estado ---------------------------------------------------

describe("cabeçalho", () => {
  test("nome, descrição, categoria, selo em texto e número de membros", async () => {
    serve({ detail: asMember("member") });
    await show();
    expect(screen.getByText("ENEM 2027")).toBeTruthy();
    expect(screen.getByText("Estudo diário")).toBeTruthy();
    expect(screen.getByText("ENEM")).toBeTruthy();
    expect(screen.getByText("Pública")).toBeTruthy();
    expect(screen.getByText("Membro")).toBeTruthy();
    expect(screen.getByText("12 membros")).toBeTruthy();
  });

  test("privada mostra o selo Privada; nome e descrição são texto puro", async () => {
    serve({
      detail: asMember("admin", { visibility: "private", join_policy: "invite", name: SCRIPT, description: SCRIPT }),
    });
    await show();
    expect(screen.getByText("Privada")).toBeTruthy();
    expect(screen.getAllByText(SCRIPT)).toHaveLength(2);
  });

  test("Ver membros leva à lista", async () => {
    serve({ detail: asMember("member") });
    await show();
    await press("Ver membros");
    expect(mockRouter.push).toHaveBeenCalledWith(membersHref("k1"));
  });

  test("tema escuro renderiza o mesmo conteúdo", async () => {
    serve({ detail: asMember("member") });
    await show(<ComunidadeScreen />, { scheme: "dark" });
    expect(screen.getByText("ENEM 2027")).toBeTruthy();
    expect(darkColors.onPastel).toBeTruthy();
  });
});

describe("releitura", () => {
  const approved = () => {
    world.detail = asMember("member", { join_policy: "approval", member_count: 13 });
    world.channels = [channel(), channel({ id: "c2", name: "avisos" })];
  };
  const pending = () => serve({ detail: community({ join_policy: "approval", my_status: "pending" }) });

  test("ao voltar o foco mostra a entrada aprovada, os canais novos e a contagem", async () => {
    pending();
    await show();
    expect(screen.getByText("Pedido enviado")).toBeTruthy();
    expect(calls("GET", "/communities/k1")).toHaveLength(1);
    expect(calls("GET", "/communities/k1/channels")).toHaveLength(1);

    approved();
    await focusScreen();
    await settle();
    expect(screen.queryByText("Pedido enviado")).toBeNull();
    expect(screen.getByText("13 membros")).toBeTruthy();
    expect(screen.getByText(/avisos/)).toBeTruthy();
    expect(calls("GET", "/communities/k1")).toHaveLength(2);
    expect(calls("GET", "/communities/k1/channels")).toHaveLength(2);
  });

  test("puxar para atualizar relê o detalhe e os canais", async () => {
    pending();
    await show();
    approved();
    await act(async () => void (await screen.getByTestId("comunidade").props.refreshControl.props.onRefresh()));
    await settle();
    expect(screen.queryByText("Pedido enviado")).toBeNull();
    expect(screen.getByText(/avisos/)).toBeTruthy();
    expect(calls("GET", "/communities/k1/channels")).toHaveLength(2);
  });
});

describe("botão de estado", () => {
  test("pública aberta: Entrar chama POST /join e vira Sair", async () => {
    serve();
    await show();
    expect(has("Pedir para entrar")).toBe(false);
    await press("Entrar");
    await settle();
    expect(calls("POST", "/communities/k1/join")).toHaveLength(1);
    expect(has("Entrar")).toBe(false);
    expect(has("Sair")).toBe(true);
    expect(screen.queryByText("Entre para participar")).toBeNull();
  });

  test("pública com aprovação: Pedir para entrar e depois Pedido enviado (texto, sem Entrar)", async () => {
    serve({ detail: community({ join_policy: "approval" }) });
    await show();
    expect(has("Entrar")).toBe(false);
    await press("Pedir para entrar");
    await settle();
    expect(calls("POST", "/communities/k1/join")).toHaveLength(1);
    expect(screen.getByText("Pedido enviado")).toBeTruthy();
    expect(has("Pedir para entrar")).toBe(false);
    expect(has("Entrar")).toBe(false);
  });

  test("pedido pendente pode ser cancelado (a API cancela pelo DELETE /membership)", async () => {
    serve({ detail: community({ join_policy: "approval", my_status: "pending" }) });
    await show();
    expect(screen.getByText("Pedido enviado")).toBeTruthy();
    await press("Cancelar pedido");
    await settle();
    expect(calls("DELETE", "/communities/k1/membership")).toHaveLength(1);
    expect(has("Pedir para entrar")).toBe(true);
  });

  test("membro: Sair pede confirmação de dois toques", async () => {
    serve({ detail: asMember("member") });
    await show();
    await press("Sair");
    expect(calls("DELETE", "/communities/k1/membership")).toHaveLength(0);
    await press("Confirmar saída");
    await settle();
    expect(calls("DELETE", "/communities/k1/membership")).toHaveLength(1);
    expect(has("Entrar")).toBe(true);
  });

  test("Cancelar desfaz a confirmação de sair", async () => {
    serve({ detail: asMember("member") });
    await show();
    await press("Sair");
    await press("Cancelar");
    expect(has("Confirmar saída")).toBe(false);
    expect(has("Sair")).toBe(true);
  });

  test("último admin: o texto do 409 da API aparece e a pessoa continua na tela", async () => {
    serve({ detail: asMember("admin") });
    world.fail["DELETE /communities/k1/membership"] = new ApiError(409, "Transfira a administracao ou apague a comunidade");
    await show();
    await press("Sair");
    await press("Confirmar saída");
    await settle();
    expect(screen.getByText("Transfira a administracao ou apague a comunidade")).toBeTruthy();
    expect(screen.getByText("ENEM 2027")).toBeTruthy();
  });

  test("nenhum botão de entrada quando a API não permitiria", async () => {
    // Quem não participa da Rede (sem nome de usuário) não entra em pública.
    serve({ me: noUsername });
    await show();
    expect(has("Entrar") || has("Pedir para entrar") || has("Sair")).toBe(false);
  });

  test("menor restrito não vê Entrar nem Pedir, mesmo que a comunidade apareça", async () => {
    serve({ me: minor, detail: community({ join_policy: "approval" }) });
    await show();
    expect(has("Entrar") || has("Pedir para entrar")).toBe(false);
  });

  test("privada de que sou membro: só Sair, nunca Entrar", async () => {
    serve({ detail: asMember("member", { visibility: "private", join_policy: "invite" }) });
    await show();
    expect(has("Entrar") || has("Pedir para entrar")).toBe(false);
    expect(has("Sair")).toBe(true);
  });

  test("erro ao entrar aparece como texto, sem esconder a comunidade", async () => {
    serve();
    world.fail["POST /communities/k1/join"] = new ApiError(429, "Muitas tentativas");
    await show();
    await press("Entrar");
    await settle();
    expect(screen.getByText("Muitas tentativas")).toBeTruthy();
    expect(has("Entrar")).toBe(true);
  });
});

// --- canais e prévia -------------------------------------------------------------------------------

describe("canais", () => {
  test("não membro lê os canais públicos (prévia) e vê o aviso Entre para participar", async () => {
    serve({ channels: [channel(), channel({ id: "c2", name: "dúvidas", topic: null })] });
    await show();
    expect(screen.getByText("Entre para participar")).toBeTruthy();
    expect(screen.getByText("# geral")).toBeTruthy();
    expect(screen.getByText("# dúvidas")).toBeTruthy();
  });

  test("membro não vê o aviso; cada canal leva ao canal", async () => {
    serve({ detail: asMember("member") });
    await show();
    expect(screen.queryByText("Entre para participar")).toBeNull();
    await press("Abrir canal geral. Avisos e dúvidas");
    expect(mockRouter.push).toHaveBeenCalledWith(channelHref("k1", "c1"));
  });

  test("sem canais legíveis: texto honesto", async () => {
    serve({ detail: asMember("member"), channels: [] });
    await show();
    expect(screen.getByText(/ainda não tem canais/i)).toBeTruthy();
  });

  test("falha ao ler os canais mostra Tentar de novo e relê", async () => {
    serve({ detail: asMember("member") });
    world.fail["GET /communities/k1/channels"] = new ApiError(500, "Erro 500");
    await show();
    await waitFor(() => expect(has("Tentar de novo")).toBe(true), { timeout: 4000 });
    delete world.fail["GET /communities/k1/channels"];
    await press("Tentar de novo");
    await settle();
    expect(screen.getByText("# geral")).toBeTruthy();
  });
});

describe("Configurar", () => {
  test.each([
    ["admin", true],
    ["moderator", true],
    ["member", false],
  ] as const)("%s: %s", async (role, shown) => {
    serve({ detail: asMember(role) });
    await show();
    expect(has("Configurar")).toBe(shown);
    if (shown) {
      await press("Configurar");
      expect(mockRouter.push).toHaveBeenCalledWith(adminHref("k1"));
    }
  });

  test("visitante não vê Configurar", async () => {
    serve();
    await show();
    expect(has("Configurar")).toBe(false);
  });
});

// --- 404 e erro ------------------------------------------------------------------------------------

describe("não encontrada", () => {
  test("id desconhecido ou invisível: o mesmo estado, sem botões de estado nem canais", async () => {
    serve({ notFound: true });
    await show();
    expect(screen.getByText("Comunidade não encontrada")).toBeTruthy();
    expect(has("Entrar") || has("Sair") || has("Configurar") || has("Ver membros")).toBe(false);
    expect(screen.queryByText("# geral")).toBeNull();
  });

  test("o 404 vence o cache: o dado antigo some da tela e do cache", async () => {
    serve({ detail: asMember("admin") });
    const { client } = await show();
    expect(screen.getByText("ENEM 2027")).toBeTruthy();
    expect(client.getQueryData(communityKeys.community("k1"))).toBeDefined();

    world.notFound = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: communityKeys.community("k1"), exact: true });
    });
    await settle();
    expect(screen.getByText("Comunidade não encontrada")).toBeTruthy();
    expect(screen.queryByText("ENEM 2027")).toBeNull();
    expect(has("Configurar")).toBe(false);
    expect(client.getQueryData(communityKeys.community("k1"))).toBeUndefined();
    expect(client.getQueryData(communityKeys.channels("k1"))).toBeUndefined();
    expect(client.getQueryData(communityKeys.members("k1"))).toBeUndefined();
  });

  test("sair de uma privada leva ao 404 e não deixa o dado antigo", async () => {
    serve({ detail: asMember("member", { visibility: "private", join_policy: "invite" }) });
    await show();
    await press("Sair");
    await press("Confirmar saída");
    await settle();
    expect(screen.getByText("Comunidade não encontrada")).toBeTruthy();
  });

  test("erro de carga: Tentar de novo relê", async () => {
    serve({ detail: asMember("member") });
    world.fail["GET /communities/k1"] = new ApiError(500, "Erro 500");
    await show();
    await waitFor(() => expect(has("Tentar de novo")).toBe(true), { timeout: 4000 });
    delete world.fail["GET /communities/k1"];
    await press("Tentar de novo");
    await settle();
    expect(screen.getByText("ENEM 2027")).toBeTruthy();
  });

  test("Voltar usa o histórico; sem histórico vai para a lista", async () => {
    serve({ detail: asMember("member") });
    await show();
    await press("Voltar");
    expect(mockRouter.back).toHaveBeenCalled();
    mockRouter.canGoBack.mockReturnValueOnce(false);
    await press("Voltar");
    expect(mockRouter.replace).toHaveBeenCalledWith("/comunidades");
  });
});

// --- membros ---------------------------------------------------------------------------------------

const roster = (...rows: Partial<MemberOut>[]) => [rows.map((row) => member(row))];
const ana = { id: "u1", username: "ana", display_name: "Ana", role: "admin" as const };
const showMembers = () => show(<MembrosScreen />);

describe("lista de membros", () => {
  test("mostra nome, @usuário e o papel como texto", async () => {
    serve({
      detail: asMember("member"),
      pages: roster(
        { role: "admin", id: "u9", display_name: "Caio", username: "caio" },
        { role: "moderator", id: "u3" },
        {},
      ),
    });
    await showMembers();
    expect(screen.getByText("Caio")).toBeTruthy();
    expect(screen.getAllByText("Bia Lima")).toHaveLength(2);
    expect(screen.getByText("Administrador")).toBeTruthy();
    expect(screen.getByText("Moderador")).toBeTruthy();
    expect(screen.getByText("Membro")).toBeTruthy();
  });

  test("pagina com Carregar mais", async () => {
    serve({
      detail: asMember("member"),
      pages: [[member({ id: "u2" })], [member({ id: "u3", display_name: "Davi", username: "davi" })]],
    });
    await showMembers();
    expect(screen.queryByText("Davi")).toBeNull();
    await press("Carregar mais");
    await settle();
    expect(screen.getByText("Davi")).toBeTruthy();
    expect(calls("GET", "/communities/k1/members?cursor=p1")).toHaveLength(1);
    expect(has("Carregar mais")).toBe(false);
  });

  test("nome vindo da API é texto puro", async () => {
    serve({ detail: asMember("member"), pages: roster({ display_name: SCRIPT }) });
    await showMembers();
    expect(screen.getByText(SCRIPT)).toBeTruthy();
  });

  test("comunidade inexistente ou invisível: o mesmo estado de não encontrada", async () => {
    serve({ notFound: true });
    await showMembers();
    expect(screen.getByText("Comunidade não encontrada")).toBeTruthy();
    expect(has("Convidar")).toBe(false);
  });

  test("falha ao carregar: Tentar de novo", async () => {
    serve({ detail: asMember("member") });
    world.fail["GET /communities/k1/members"] = new ApiError(500, "Erro 500");
    await showMembers();
    await waitFor(() => expect(has("Tentar de novo")).toBe(true), { timeout: 4000 });
  });
});

describe("menu por membro: só o que a API permitiria", () => {
  const actions = () => screen.queryAllByRole("button", { name: /^Ações de / });

  test("member comum não vê menu em ninguém", async () => {
    serve({ detail: asMember("member"), pages: roster(ana, {}, { id: "u3", display_name: "Davi", role: "moderator" }) });
    await showMembers();
    expect(actions()).toHaveLength(0);
  });

  test("moderador: remover e banir só sobre member; nada sobre admin, moderador ou si mesmo", async () => {
    serve({
      detail: asMember("moderator"),
      me: me({ id: "u5", username: "mod", display_name: "Moda" }),
      pages: roster(
        ana,
        { id: "u3", display_name: "Davi", username: "davi", role: "moderator" },
        { id: "u5", display_name: "Moda", username: "mod", role: "moderator" },
        {},
      ),
    });
    await showMembers();
    expect(actions().map((a) => a.props.accessibilityLabel)).toEqual(["Ações de Bia Lima"]);
    await press("Ações de Bia Lima");
    expect(has("Remover da comunidade")).toBe(true);
    expect(has("Banir da comunidade")).toBe(true);
    expect(has("Mudar papel")).toBe(false);
  });

  test("admin: remove e bane qualquer outro (inclusive outro admin) e muda papéis; nada sobre si", async () => {
    serve({
      detail: asMember("admin"),
      pages: roster(ana, { id: "u3", display_name: "Davi", username: "davi", role: "admin" }, {}),
    });
    await showMembers();
    expect(actions().map((a) => a.props.accessibilityLabel)).toEqual(["Ações de Davi", "Ações de Bia Lima"]);
    await press("Ações de Davi");
    expect(has("Remover da comunidade")).toBe(true);
    expect(has("Banir da comunidade")).toBe(true);
    expect(has("Mudar papel")).toBe(true);
  });

  test("remover pede confirmação: o primeiro toque não chama a API", async () => {
    serve({ detail: asMember("moderator"), pages: roster({}) });
    await showMembers();
    await press("Ações de Bia Lima");
    await press("Remover da comunidade");
    expect(calls("DELETE", "/communities/k1/members/u2")).toHaveLength(0);
    await press("Confirmar remoção");
    await settle();
    expect(calls("DELETE", "/communities/k1/members/u2")).toHaveLength(1);
  });

  test("banir pede confirmação e Cancelar desiste", async () => {
    serve({ detail: asMember("moderator"), pages: roster({}) });
    await showMembers();
    await press("Ações de Bia Lima");
    await press("Banir da comunidade");
    expect(calls("PUT", "/communities/k1/bans/u2")).toHaveLength(0);
    await press("Cancelar");
    expect(has("Confirmar banimento")).toBe(false);
    expect(calls("PUT", "/communities/k1/bans/u2")).toHaveLength(0);

    await press("Ações de Bia Lima");
    await press("Banir da comunidade");
    await press("Confirmar banimento");
    await settle();
    expect(calls("PUT", "/communities/k1/bans/u2")).toHaveLength(1);
  });

  test("mudar papel: só admin; envia o papel escolhido", async () => {
    serve({ detail: asMember("admin"), pages: roster({}) });
    await showMembers();
    await press("Ações de Bia Lima");
    await press("Mudar papel");
    expect(has("Tornar membro")).toBe(false); // o papel atual não é uma escolha
    await press("Tornar moderador");
    await settle();
    expect(calls("PUT", "/communities/k1/members/u2/role")[0][1]).toEqual({
      method: "PUT",
      body: { role: "moderator" },
    });
  });

  test("erro da API aparece como texto e o menu continua aberto", async () => {
    serve({ detail: asMember("admin"), pages: roster({ role: "admin" }) });
    world.fail["PUT /communities/k1/members/u2/role"] = new ApiError(409, "Transfira a administracao ou apague a comunidade");
    await showMembers();
    await press("Ações de Bia Lima");
    await press("Mudar papel");
    await press("Tornar membro");
    await settle();
    expect(screen.getByText("Transfira a administracao ou apague a comunidade")).toBeTruthy();
  });
});

describe("Convidar", () => {
  test("moderador e admin de pública veem; leva à tela de configurar", async () => {
    serve({ detail: asMember("moderator"), pages: roster({}) });
    await showMembers();
    await press("Convidar");
    expect(mockRouter.push).toHaveBeenCalledWith(adminHref("k1"));
  });

  test("member comum e visitante não veem", async () => {
    serve({ detail: asMember("member"), pages: roster({}) });
    await showMembers();
    expect(has("Convidar")).toBe(false);
  });

  test("menor restrito não vê Convidar em comunidade pública", async () => {
    serve({ me: minor, detail: asMember("admin"), pages: roster({}) });
    await showMembers();
    expect(has("Convidar")).toBe(false);
  });

  test("menor restrito vê Convidar em privada que administra", async () => {
    serve({
      me: minor,
      detail: asMember("admin", { visibility: "private", join_policy: "invite" }),
      pages: roster({}),
    });
    await showMembers();
    expect(has("Convidar")).toBe(true);
  });
});
