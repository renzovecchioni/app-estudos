import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";

import ConfigurarScreen from "@/app/(tabs)/comunidades/[id]/configurar";
import { ApiError, api } from "@/api/client";
import { communityKeys } from "@/api/communities";
import type {
  ChannelOut,
  CommunityOut,
  JoinRequestOut,
  Me,
  MemberOut,
  PendingInvitationOut,
  PersonOut,
  Role,
} from "@/api/types";
import * as upload from "@/lib/upload";

import { renderScreen } from "./helpers/render";

const mockRouter = { replace: jest.fn(), dismissTo: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
const mockParams = { id: "k1" };
jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => require("./helpers/client").mockClient());
jest.mock("@/lib/upload", () => ({ ...jest.requireActual("@/lib/upload"), pickImage: jest.fn(), pickPdf: jest.fn() }));

const apiMock = api as jest.Mock;
const pickImage = upload.pickImage as jest.Mock;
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

const community = (over: Partial<CommunityOut> = {}): CommunityOut => ({
  id: "k1",
  name: "ENEM 2027",
  description: "Estudo diário",
  category: "enem",
  visibility: "public",
  join_policy: "approval",
  image_file_id: null,
  member_count: 4,
  my_role: "admin",
  my_status: "active",
  ...over,
});
const as = (role: Role | null, over: Partial<CommunityOut> = {}) =>
  community({ my_role: role, my_status: role ? "active" : null, ...over });
const channel = (over: Partial<ChannelOut> = {}): ChannelOut => ({
  id: "c1",
  name: "geral",
  topic: "Avisos",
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
const self = member({ id: "u1", username: "ana", display_name: "Ana", role: "admin" });
const request = (over: Partial<JoinRequestOut> = {}): JoinRequestOut => ({
  id: "u5",
  username: "caio",
  display_name: "Caio Reis",
  avatar_file_id: null,
  requested_at: "2026-12-21T10:00:00Z",
  ...over,
});
const person = (over: Partial<PersonOut> = {}): PersonOut => ({
  id: "u7",
  username: "dani",
  display_name: "Dani Souza",
  ...over,
});

const sentInvite = (over: Partial<PendingInvitationOut> = {}): PendingInvitationOut => ({
  id: "i9",
  username: "caio",
  inviter_username: "ana",
  can_revoke: true,
  created_at: "2026-12-21T10:00:00Z",
  ...over,
});

type World = {
  me: Me;
  detail: CommunityOut;
  channels: ChannelOut[];
  members: MemberOut[];
  requests: JoinRequestOut[];
  bans: PersonOut[];
  /** Convites pendentes, do mais novo ao mais antigo; `pageSize` por página. */
  sent: PendingInvitationOut[];
  pageSize: number;
  channelMembers: Record<string, PersonOut[]>;
  fail: Record<string, Error>;
  notFound: boolean;
};
let world: World;

/** Um servidor falso com estado: cada ação muda o que as leituras seguintes devolvem. */
function serve(over: Partial<World> = {}) {
  world = {
    me: adult,
    detail: community(),
    channels: [channel()],
    members: [self, member(), member({ id: "u3", username: "leo", display_name: "Leo", role: "moderator" })],
    requests: [],
    bans: [],
    sent: [],
    pageSize: 20,
    channelMembers: {},
    fail: {},
    notFound: false,
    ...over,
  };
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? "GET";
    const failure = world.fail[`${method} ${path}`];
    if (failure) throw failure;
    const body = init?.body as Record<string, unknown> | undefined;
    if (path === "/me") return world.me;
    if (path.startsWith("/communities/k1") && method === "GET" && world.notFound) {
      throw new ApiError(404, "Comunidade nao encontrada");
    }
    if (path === "/communities/k1" && method === "GET") return { ...world.detail, channels: world.channels };
    if (path === "/communities/k1" && method === "PATCH") {
      world.detail = { ...world.detail, ...(body as Partial<CommunityOut>) };
      return world.detail;
    }
    if (path === "/communities/k1" && method === "DELETE") return undefined;
    if (path === "/communities/k1/channels" && method === "GET") return world.channels;
    if (path === "/communities/k1/channels" && method === "POST") {
      const created = channel({ id: "cN", name: String(body!.name), visibility: body!.visibility as "public" });
      world.channels = [...world.channels, created];
      return created;
    }
    if (path.startsWith("/communities/k1/members") && method === "GET") {
      return { items: world.members, next_cursor: null };
    }
    if (/^\/communities\/k1\/members\/u\d+\/role$/.test(path)) {
      const id = path.split("/")[4];
      world.members = world.members.map((m) => (m.id === id ? { ...m, role: body!.role as Role } : m));
      return { status: "active", role: body!.role };
    }
    if (path === "/communities/k1/requests" && method === "GET") return world.requests;
    if (path.startsWith("/communities/k1/requests/") && method === "PUT") {
      const id = path.split("/")[4];
      world.requests = world.requests.filter((r) => r.id !== id);
      return { status: body!.accept ? "active" : "none", role: null };
    }
    if (path === "/communities/k1/bans" && method === "GET") return world.bans;
    if (path.startsWith("/communities/k1/bans/") && method === "DELETE") {
      const id = path.split("/")[4];
      world.bans = world.bans.filter((b) => b.id !== id);
      return { status: "none", role: null };
    }
    if (path === "/communities/k1/invitations" && method === "POST") {
      world.sent = [sentInvite({ id: "i1", username: String(body!.username) }), ...world.sent];
      return { id: "i1", community_id: "k1", username: body!.username, created_at: "2026-12-21T10:00:00Z" };
    }
    if (path.startsWith("/communities/k1/invitations") && method === "GET") {
      const from = Number(/cursor=(\d+)/.exec(path)?.[1] ?? 0);
      const to = from + world.pageSize;
      return { items: world.sent.slice(from, to), next_cursor: to < world.sent.length ? String(to) : null };
    }
    if (path.startsWith("/invitations/") && method === "DELETE") {
      world.sent = world.sent.filter((i) => i.id !== path.split("/")[2]);
      return undefined;
    }
    if (path === "/communities/k1/membership" && method === "DELETE") return { status: "none", role: null };
    if (/^\/channels\/c\w+$/.test(path) && method === "PATCH") {
      const id = path.split("/")[2];
      world.channels = world.channels.map((c) =>
        c.id === id ? { ...c, ...(body as Partial<ChannelOut>), topic: "topic" in body! ? (body!.topic as string | null) : c.topic } : c,
      );
      return world.channels.find((c) => c.id === id);
    }
    if (/^\/channels\/c\w+$/.test(path) && method === "DELETE") {
      const id = path.split("/")[2];
      world.channels = world.channels.filter((c) => c.id !== id);
      return undefined;
    }
    if (/^\/channels\/c\w+\/members$/.test(path) && method === "GET") {
      const id = path.split("/")[2];
      return { items: world.channelMembers[id] ?? [], public: false };
    }
    if (/^\/channels\/c\w+\/members\/u\d+$/.test(path)) {
      const [, , channelId, , userId] = path.split("/");
      const list = world.channelMembers[channelId] ?? [];
      if (method === "PUT") {
        const found = world.members.find((m) => m.id === userId)!;
        world.channelMembers[channelId] = [...list, person({ id: found.id, username: found.username, display_name: found.display_name })];
      } else {
        world.channelMembers[channelId] = list.filter((p) => p.id !== userId);
        // O moderador que se tira de um canal privado deixa de lê-lo.
        if (userId === "u1" && world.detail.my_role === "moderator") {
          world.channels = world.channels.filter((c) => c.id !== channelId);
        }
      }
      return { user_id: userId, in_channel: method === "PUT" };
    }
    if (path === "/files" && method === "POST") return { id: "f1", mime: "image/png", size_bytes: 10 };
    if (path.startsWith("/files/") && method === "DELETE") return undefined;
    throw new Error(`rota inesperada ${method} ${path}`);
  });
}

const calls = (method: string, path: string) =>
  apiMock.mock.calls.filter(([p, i]) => p === path && (i?.method ?? "GET") === method);
const bodyOf = (method: string, path: string) => calls(method, path)[0]?.[1]?.body;
const press = async (label: string) => {
  await fireEvent.press(screen.getByRole("button", { name: label }));
};
const has = (label: string) => screen.queryByRole("button", { name: label }) !== null;
const type = async (label: string, text: string) => {
  await fireEvent.changeText(screen.getByLabelText(label), text);
};
const wait = (ms: number) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
let queryClient: { isFetching: () => number; isMutating: () => number } | undefined;
/** 60 ms e, com a máquina carregada, até mais 1 s enquanto houver leitura ou gravação. */
async function settle() {
  await wait(60);
  for (let i = 0; i < 50 && (queryClient?.isFetching() || queryClient?.isMutating()); i++) await wait(20);
  // O TanStack Query entrega o resultado à tela num `setTimeout(0)` depois de zerar os contadores.
  await wait(20);
}
const heading = (name: string) => screen.queryByRole("header", { name }) !== null;
const isDisabled = (el: { props: { accessibilityState?: { disabled?: boolean } } }) => !!el.props.accessibilityState?.disabled;

async function show(opts?: Parameters<typeof renderScreen>[1]) {
  const view = await renderScreen(<ConfigurarScreen />, opts);
  queryClient = view.client;
  await settle();
  return view;
}
/** Toca e deixa a resposta e as releituras terminarem. */
async function tap(label: string) {
  await press(label);
  await settle();
}

beforeEach(() => {
  apiMock.mockReset();
  pickImage.mockReset();
  Object.values(mockRouter).forEach((fn) => fn.mockClear());
  mockRouter.canGoBack.mockReturnValue(true);
  mockParams.id = "k1";
});

// --- quem entra ------------------------------------------------------------------------------------

describe("acesso à tela", () => {
  test.each([
    ["member", as("member")],
    ["pendente", community({ my_role: null, my_status: "pending" })],
    ["não membro", as(null)],
  ])("%s vê o mesmo estado de comunidade não encontrada e nada é lido", async (_n, detail) => {
    serve({ detail });
    await show();
    expect(screen.getByText("Comunidade não encontrada")).toBeTruthy();
    for (const name of ["Dados", "Pedidos de entrada", "Convidar", "Canais", "Banidos"]) expect(heading(name)).toBe(false);
    expect(has("Sair da comunidade")).toBe(false);
    expect(apiMock.mock.calls.map(([p]) => p).filter((p) => /requests|bans|members|invitations/.test(p))).toEqual([]);
  });

  test("comunidade inexistente ou de que a pessoa não pode saber: o mesmo estado", async () => {
    serve({ notFound: true });
    await show();
    expect(screen.getByText("Comunidade não encontrada")).toBeTruthy();
  });

  test("o 404 vence o cache: quem perdeu o acesso não continua vendo a tela de admin", async () => {
    serve({ requests: [request()] });
    const { client } = await show();
    // Sem o cache do Jest (caso do CI) o `settle` de 60 ms nem sempre basta: esperar o elemento.
    expect(await screen.findByText("Caio Reis")).toBeTruthy();
    world.notFound = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: communityKeys.community("k1") });
    });
    expect(await screen.findByText("Comunidade não encontrada")).toBeTruthy();
    expect(screen.queryByText("Caio Reis")).toBeNull();
  });

  test("Voltar usa a pilha, ou a lista quando não há tela anterior", async () => {
    serve();
    await show();
    await tap("Voltar");
    expect(mockRouter.back).toHaveBeenCalled();
    mockRouter.canGoBack.mockReturnValue(false);
    await tap("Voltar");
    expect(mockRouter.replace).toHaveBeenCalledWith("/comunidades");
  });

  test("carregando e erro de leitura com Tentar de novo", async () => {
    serve();
    world.fail["GET /communities/k1"] = new ApiError(500, "Erro 500");
    await renderScreen(<ConfigurarScreen />);
    // Erro 5xx de leitura tem uma nova tentativa depois de 1 s (`retryTransient`).
    expect(await screen.findByText("Não foi possível carregar a comunidade.", {}, { timeout: 4000 })).toBeTruthy();
    delete world.fail["GET /communities/k1"];
    await tap("Tentar de novo");
    expect(heading("Canais")).toBe(true);
  });
});

describe("o que cada papel vê", () => {
  test("moderador: pedidos, convites, canais e banidos; nada de dados, papéis, apagar nem desbanir", async () => {
    serve({
      detail: as("moderator"),
      requests: [request()],
      bans: [person()],
      channelMembers: { c2: [person({ id: "u1", username: "ana", display_name: "Ana" })] },
      channels: [channel(), channel({ id: "c2", name: "segredo", visibility: "private" })],
    });
    await show();
    expect(heading("Pedidos de entrada")).toBe(true);
    expect(heading("Convidar")).toBe(true);
    expect(heading("Canais")).toBe(true);
    expect(heading("Banidos")).toBe(true);
    expect(screen.getByText("Dani Souza")).toBeTruthy();
    expect(has("Novo canal")).toBe(true);
    expect(has("Editar canal geral")).toBe(true);
    // O que só o administrador faz.
    expect(heading("Dados")).toBe(false);
    expect(has("Salvar alterações")).toBe(false);
    expect(heading("Apagar comunidade")).toBe(false);
    expect(has("Apagar comunidade")).toBe(false);
    expect(has("Apagar canal geral")).toBe(false);
    expect(has("Desbanir Dani Souza")).toBe(false);
    expect(screen.queryByText(/Promover/)).toBeNull();
    // Mas pode sair.
    expect(has("Sair da comunidade")).toBe(true);
    // E a API só recebeu leituras permitidas ao papel.
    expect(calls("GET", "/communities/k1/requests")).toHaveLength(1);
  });

  test("administrador vê tudo", async () => {
    serve({ requests: [request()], bans: [person()] });
    await show();
    for (const name of ["Dados", "Pedidos de entrada", "Convidar", "Canais", "Banidos", "Apagar comunidade"]) {
      expect(heading(name)).toBe(true);
    }
    expect(has("Salvar alterações")).toBe(true);
  });

  test("comunidade privada: sem pedidos de entrada (só há convite)", async () => {
    serve({ detail: as("admin", { visibility: "private", join_policy: "invite" }) });
    await show();
    expect(heading("Pedidos de entrada")).toBe(false);
    expect(calls("GET", "/communities/k1/requests")).toHaveLength(0);
    expect(heading("Convidar")).toBe(true);
  });

  test("menor restrito convida em comunidade privada", async () => {
    serve({ me: minor, detail: as("admin", { visibility: "private", join_policy: "invite" }) });
    await show();
    expect(heading("Convidar")).toBe(true);
  });

  test("menor restrito em comunidade pública não vê Convidar", async () => {
    serve({ me: minor, detail: as("admin") });
    await show();
    expect(heading("Convidar")).toBe(false);
  });

  test("tema escuro renderiza o mesmo conteúdo", async () => {
    serve();
    await show({ scheme: "dark" });
    expect(heading("Canais")).toBe(true);
  });
});

// --- Dados -----------------------------------------------------------------------------------------

describe("dados da comunidade", () => {
  test("a visibilidade aparece em texto, com o motivo, e não há como mudá-la", async () => {
    serve();
    await show();
    expect(screen.getByText("Quem pode ver")).toBeTruthy();
    expect(screen.getByText("Pública")).toBeTruthy();
    expect(screen.getByText("A visibilidade não pode ser alterada depois de criada.")).toBeTruthy();
    expect(has("Visibilidade Privada")).toBe(false);
  });

  test("sem mudança o botão fica desabilitado; mudar nome e categoria envia só isso, sem visibility", async () => {
    serve();
    await show();
    expect(isDisabled(screen.getByRole("button", { name: "Salvar alterações" }))).toBe(true);
    await type("Nome", "  ENEM 2028  ");
    await press("Categoria Vestibular");
    await tap("Salvar alterações");
    expect(calls("PATCH", "/communities/k1")).toHaveLength(1);
    expect(bodyOf("PATCH", "/communities/k1")).toEqual({ name: "ENEM 2028", category: "vestibular" });
    expect(bodyOf("PATCH", "/communities/k1")).not.toHaveProperty("visibility");
    expect(screen.getByText("Dados salvos.")).toBeTruthy();
    expect(isDisabled(screen.getByRole("button", { name: "Salvar alterações" }))).toBe(true);
  });

  test("limpar a descrição envia null; a política de entrada muda só em pública", async () => {
    serve();
    await show();
    await type("Descrição (opcional)", "   ");
    await tap("Entrada livre");
    await tap("Salvar alterações");
    expect(bodyOf("PATCH", "/communities/k1")).toEqual({ description: null, join_policy: "open" });
  });

  test("privada: a entrada é só por convite, sem escolha, e join_policy nunca vai", async () => {
    serve({ detail: as("admin", { visibility: "private", join_policy: "invite" }) });
    await show();
    expect(screen.getAllByText("Só por convite").length).toBeGreaterThan(0);
    expect(has("Entrada livre")).toBe(false);
    await type("Nome", "Grupo novo");
    await tap("Salvar alterações");
    expect(bodyOf("PATCH", "/communities/k1")).toEqual({ name: "Grupo novo" });
  });

  test("nome curto demais: aviso e nenhuma chamada", async () => {
    serve();
    await show();
    await type("Nome", "ab");
    await tap("Salvar alterações");
    expect(screen.getByText("O nome precisa ter de 3 a 60 caracteres.")).toBeTruthy();
    expect(calls("PATCH", "/communities/k1")).toHaveLength(0);
  });

  test("descrição acima de 500 caracteres: aviso e nenhuma chamada", async () => {
    serve();
    await show();
    await type("Descrição (opcional)", "a".repeat(501));
    await tap("Salvar alterações");
    expect(screen.getByText("A descrição pode ter até 500 caracteres.")).toBeTruthy();
    expect(calls("PATCH", "/communities/k1")).toHaveLength(0);
  });

  test("erro da API aparece como texto", async () => {
    serve();
    world.fail["PATCH /communities/k1"] = new ApiError(403, "So um administrador da comunidade pode fazer isso");
    await show();
    await type("Nome", "Outro nome");
    await tap("Salvar alterações");
    expect(screen.getByText("So um administrador da comunidade pode fazer isso")).toBeTruthy();
    expect(screen.queryByText("Dados salvos.")).toBeNull();
  });

  test("dois toques seguidos em Salvar mandam um PATCH só", async () => {
    serve();
    await show();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const base = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path === "/communities/k1" && init?.method === "PATCH") await held;
      return base(path, init);
    });
    await type("Nome", "Outro nome");
    await press("Salvar alterações");
    await press("Salvar alterações");
    await act(async () => release());
    await settle();
    expect(calls("PATCH", "/communities/k1")).toHaveLength(1);
  });

  test("imagem: sobe pelo seletor e o id vai no PATCH; trocar não duplica o envio", async () => {
    pickImage.mockResolvedValue({ uri: "file:///capa.png", name: "capa.png", mimeType: "image/png" });
    serve();
    await show();
    await tap("Escolher imagem");
    expect(screen.getByText("Enviado")).toBeTruthy();
    await tap("Salvar alterações");
    expect(bodyOf("PATCH", "/communities/k1")).toEqual({ image_file_id: "f1" });
    // O arquivo agora é da comunidade: não é apagado.
    expect(calls("DELETE", "/files/f1")).toHaveLength(0);
  });

  test("sair da tela sem salvar apaga a imagem já enviada (ela ainda não é de ninguém)", async () => {
    pickImage.mockResolvedValue({ uri: "file:///capa.png", name: "capa.png", mimeType: "image/png" });
    serve();
    const view = await show();
    await tap("Escolher imagem");
    expect(screen.getByText("Enviado")).toBeTruthy();
    view.unmount();
    await waitFor(() => expect(calls("DELETE", "/files/f1")).toHaveLength(1));
  });

  test("imagem atual pode ser removida: image_file_id vai como null", async () => {
    serve({ detail: as("admin", { image_file_id: "f9" }) });
    await show();
    await tap("Remover imagem atual");
    await tap("Salvar alterações");
    expect(bodyOf("PATCH", "/communities/k1")).toEqual({ image_file_id: null });
  });

  test("imagem enviada e depois removida apaga o arquivo, e o PATCH não a leva", async () => {
    pickImage.mockResolvedValue({ uri: "file:///capa.png", name: "capa.png", mimeType: "image/png" });
    serve();
    await show();
    await tap("Escolher imagem");
    await tap("Remover imagem");
    expect(calls("DELETE", "/files/f1")).toHaveLength(1);
    expect(isDisabled(screen.getByRole("button", { name: "Salvar alterações" }))).toBe(true);
  });

  test("menor restrito (admin de privada) não tem controle de imagem", async () => {
    serve({ me: minor, detail: as("admin", { visibility: "private", join_policy: "invite", image_file_id: "f9" }) });
    await show();
    expect(has("Escolher imagem")).toBe(false);
    expect(has("Remover imagem atual")).toBe(false);
  });

  test("nome e descrição com HTML aparecem como texto puro", async () => {
    serve({ detail: as("admin", { name: SCRIPT, description: SCRIPT }) });
    await show();
    expect(screen.getAllByDisplayValue(SCRIPT)).toHaveLength(2);
  });
});

// --- Pedidos de entrada ----------------------------------------------------------------------------

describe("pedidos de entrada", () => {
  test("lista, aceita e recusa; quem foi respondido sai da lista", async () => {
    serve({ requests: [request(), request({ id: "u6", username: "eva", display_name: "Eva" })] });
    await show();
    expect(screen.getByText("Caio Reis")).toBeTruthy();
    await tap("Aceitar pedido de Caio Reis");
    expect(bodyOf("PUT", "/communities/k1/requests/u5")).toEqual({ accept: true });
    expect(screen.queryByText("Caio Reis")).toBeNull();
    await tap("Recusar pedido de Eva");
    expect(bodyOf("PUT", "/communities/k1/requests/u6")).toEqual({ accept: false });
    expect(screen.getByText("Nenhum pedido esperando resposta.")).toBeTruthy();
  });

  test("pedido já respondido por outro moderador (404): aviso e some da lista", async () => {
    serve({ requests: [request()] });
    await show();
    // Outro moderador respondeu antes: o servidor já não o lista e responde 404 ao nosso toque.
    const base = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
      if (path === "/communities/k1/requests/u5" && init?.method === "PUT") {
        world.requests = [];
        throw new ApiError(404, "Pedido nao encontrado");
      }
      return base(path, init);
    });
    await tap("Aceitar pedido de Caio Reis");
    expect(screen.getByText("Este pedido já foi respondido.")).toBeTruthy();
    expect(screen.queryByText("Caio Reis")).toBeNull();
  });

  test("dois toques seguidos respondem uma vez só", async () => {
    serve({ requests: [request()] });
    await show();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const base = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path === "/communities/k1/requests/u5" && init?.method === "PUT") await held;
      return base(path, init);
    });
    await press("Aceitar pedido de Caio Reis");
    await press("Recusar pedido de Caio Reis");
    await act(async () => release());
    await settle();
    expect(calls("PUT", "/communities/k1/requests/u5")).toHaveLength(1);
  });

  test("outro erro mostra o texto da API", async () => {
    serve({ requests: [request()] });
    world.fail["PUT /communities/k1/requests/u5"] = new ApiError(429, "Muitas acoes em pouco tempo");
    await show();
    await tap("Aceitar pedido de Caio Reis");
    expect(screen.getByText("Muitas acoes em pouco tempo")).toBeTruthy();
    expect(screen.getByText("Caio Reis")).toBeTruthy();
  });

  test("nome de quem pede é texto puro", async () => {
    serve({ requests: [request({ display_name: SCRIPT })] });
    await show();
    expect(screen.getByText(SCRIPT)).toBeTruthy();
  });
});

// --- Convidar --------------------------------------------------------------------------------------

describe("convidar", () => {
  test("envia o username sem @ nem espaços e mostra a confirmação", async () => {
    serve();
    await show();
    expect(isDisabled(screen.getByRole("button", { name: "Convidar" }))).toBe(true);
    await type("Nome de usuário", "  @bia ");
    await tap("Convidar");
    expect(bodyOf("POST", "/communities/k1/invitations")).toEqual({ username: "bia" });
    expect(screen.getByText("Convite enviado para @bia.")).toBeTruthy();
    expect(screen.getByLabelText("Nome de usuário").props.value).toBe("");
  });

  test("404 mostra sempre o mesmo texto, sem dizer o motivo", async () => {
    serve();
    world.fail["POST /communities/k1/invitations"] = new ApiError(404, "Comunidade nao encontrada");
    await show();
    await type("Nome de usuário", "ninguem");
    await tap("Convidar");
    expect(screen.getByText("Não foi possível convidar esse usuário")).toBeTruthy();
    expect(screen.queryByText(/Convite enviado/)).toBeNull();
    expect(screen.queryByText("Comunidade nao encontrada")).toBeNull();
  });

  test("409 (limite de convites pendentes) mostra o limite", async () => {
    serve();
    world.fail["POST /communities/k1/invitations"] = new ApiError(409, "Esta comunidade ja tem 100 convites sem resposta");
    await show();
    await type("Nome de usuário", "bia");
    await tap("Convidar");
    expect(screen.getByText(/já tem 100 convites sem resposta/)).toBeTruthy();
  });

  test("lista os convites sem resposta e revoga; quem não pode revogar só vê", async () => {
    serve({
      detail: as("moderator"),
      sent: [sentInvite(), sentInvite({ id: "i8", username: "duda", inviter_username: "leo", can_revoke: false })],
    });
    await show();
    expect(screen.getByText("@caio")).toBeTruthy();
    expect(screen.getByText("Convite de @ana")).toBeTruthy();
    expect(screen.getByText("@duda")).toBeTruthy();
    expect(has("Revogar convite de @duda")).toBe(false);
    await tap("Revogar convite de @caio");
    expect(calls("DELETE", "/invitations/i9")).toHaveLength(1);
    expect(screen.queryByText("@caio")).toBeNull();
    expect(screen.getByText("@duda")).toBeTruthy();
  });

  test("o convite enviado entra na lista", async () => {
    serve();
    await show();
    expect(screen.getByText("Nenhum convite sem resposta.")).toBeTruthy();
    await type("Nome de usuário", "bia");
    await tap("Convidar");
    expect(has("Revogar convite de @bia")).toBe(true);
    expect(screen.queryByText("Nenhum convite sem resposta.")).toBeNull();
  });

  test("convite já respondido (404 ao revogar): avisa e relê a lista", async () => {
    serve({ sent: [sentInvite()] });
    await show();
    world.fail["DELETE /invitations/i9"] = new ApiError(404, "Convite nao encontrado");
    world.sent = [];
    await tap("Revogar convite de @caio");
    expect(screen.getByText("Este convite já foi respondido ou cancelado.")).toBeTruthy();
    expect(screen.queryByText("@caio")).toBeNull();
  });

  test("um Revogar por vez: o segundo toque antes da resposta não manda outro", async () => {
    serve({ sent: [sentInvite(), sentInvite({ id: "i8", username: "duda" })] });
    await show();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const base = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (init?.method === "DELETE") await held;
      return base(path, init);
    });
    await press("Revogar convite de @caio");
    await press("Revogar convite de @duda");
    await act(async () => release());
    await settle();
    const deleted = apiMock.mock.calls.filter(([, i]) => i?.method === "DELETE").map(([p]) => p);
    expect(deleted).toEqual(["/invitations/i9"]);
  });

  test("lista longa: Carregar mais traz os seguintes", async () => {
    serve({ sent: [sentInvite(), sentInvite({ id: "i8", username: "duda" })], pageSize: 1 });
    await show();
    expect(screen.queryByText("@duda")).toBeNull();
    await tap("Carregar mais convites");
    expect(screen.getByText("@caio")).toBeTruthy();
    expect(screen.getByText("@duda")).toBeTruthy();
    expect(has("Carregar mais convites")).toBe(false);
  });

  test("falha ao carregar mais mantém os que já apareceram e oferece tentar de novo", async () => {
    serve({ sent: [sentInvite(), sentInvite({ id: "i8", username: "duda" })], pageSize: 1 });
    await show();
    world.fail["GET /communities/k1/invitations?cursor=1"] = new ApiError(403, "Sem permissao");
    await tap("Carregar mais convites");
    expect(screen.getByText("@caio")).toBeTruthy();
    delete world.fail["GET /communities/k1/invitations?cursor=1"];
    await tap("Tentar de novo");
    expect(screen.getByText("@duda")).toBeTruthy();
  });

  test("falha ao ler a lista não impede de convidar", async () => {
    serve();
    world.fail["GET /communities/k1/invitations"] = new ApiError(403, "Sem permissao");
    await show();
    expect(has("Tentar de novo")).toBe(true);
    await type("Nome de usuário", "bia");
    await tap("Convidar");
    expect(screen.getByText("Convite enviado para @bia.")).toBeTruthy();
  });

  test("convidado ou convidador que apagou o nome continua na lista", async () => {
    serve({ sent: [sentInvite({ username: null, inviter_username: null })] });
    await show();
    expect(screen.getByText("Pessoa sem nome de usuário")).toBeTruthy();
    expect(screen.queryByText(/null/)).toBeNull();
    await tap("Revogar convite de pessoa sem nome de usuário");
    expect(calls("DELETE", "/invitations/i9")).toHaveLength(1);
  });

  test("dois toques seguidos mandam um convite só", async () => {
    serve();
    await show();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const base = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path.endsWith("/invitations")) await held;
      return base(path, init);
    });
    await type("Nome de usuário", "bia");
    await press("Convidar");
    await press("Convidar");
    await act(async () => release());
    await settle();
    expect(calls("POST", "/communities/k1/invitations")).toHaveLength(1);
  });
});

// --- Canais ----------------------------------------------------------------------------------------

describe("canais", () => {
  test("lista os canais com a etiqueta Privado em texto", async () => {
    serve({ channels: [channel(), channel({ id: "c2", name: "segredo", visibility: "private", topic: null })] });
    await show();
    expect(screen.getByText("# geral")).toBeTruthy();
    expect(screen.getByText("# segredo")).toBeTruthy();
    expect(screen.getByText("Privado")).toBeTruthy();
  });

  test("criar canal público envia nome e tópico, sem member_ids", async () => {
    serve();
    await show();
    await tap("Novo canal");
    await type("Nome do canal", " avisos ");
    await type("Tópico (opcional)", "Só novidades");
    await tap("Criar canal");
    expect(bodyOf("POST", "/communities/k1/channels")).toEqual({
      name: "avisos",
      topic: "Só novidades",
      visibility: "public",
    });
    expect(screen.getByText("# avisos")).toBeTruthy();
    expect(has("Criar canal")).toBe(false);
  });

  test("criar canal privado envia os membros escolhidos (sem a própria pessoa)", async () => {
    serve();
    await show();
    await tap("Novo canal");
    await type("Nome do canal", "monitores");
    await tap("Canal privado");
    expect(has("Incluir @ana")).toBe(false);
    await press("Incluir @bia");
    await press("Incluir @leo");
    await press("Incluir @leo"); // desmarca
    await tap("Criar canal");
    expect(bodyOf("POST", "/communities/k1/channels")).toEqual({
      name: "monitores",
      visibility: "private",
      member_ids: ["u2"],
    });
  });

  test("canal privado sem ninguém escolhido envia lista vazia", async () => {
    serve();
    await show();
    await tap("Novo canal");
    await type("Nome do canal", "so-eu");
    await tap("Canal privado");
    await tap("Criar canal");
    expect(bodyOf("POST", "/communities/k1/channels")).toEqual({ name: "so-eu", visibility: "private", member_ids: [] });
  });

  test("nome vazio ou acima de 40 caracteres: aviso e nenhuma chamada", async () => {
    serve();
    await show();
    await tap("Novo canal");
    await tap("Criar canal");
    expect(screen.getByText("O nome do canal precisa ter de 1 a 40 caracteres.")).toBeTruthy();
    await type("Nome do canal", "x".repeat(41));
    await tap("Criar canal");
    expect(calls("POST", "/communities/k1/channels")).toHaveLength(0);
  });

  test("409 de limite e de nome repetido viram texto", async () => {
    serve();
    await show();
    await tap("Novo canal");
    await type("Nome do canal", "geral");
    world.fail["POST /communities/k1/channels"] = new ApiError(409, "Limite de 20 canais por comunidade atingido");
    await tap("Criar canal");
    expect(screen.getByText("A comunidade já tem 20 canais, o máximo permitido. Apague um para criar outro.")).toBeTruthy();
    world.fail["POST /communities/k1/channels"] = new ApiError(409, "Ja existe um canal com este nome");
    await tap("Criar canal");
    expect(screen.getByText("Já existe um canal com este nome.")).toBeTruthy();
  });

  test("Cancelar fecha o formulário sem chamar a API", async () => {
    serve();
    await show();
    await tap("Novo canal");
    await tap("Cancelar");
    expect(has("Criar canal")).toBe(false);
    expect(calls("POST", "/communities/k1/channels")).toHaveLength(0);
  });

  test("editar: muda só o que mudou; apagar o tópico envia null", async () => {
    serve();
    await show();
    await tap("Editar canal geral");
    expect(screen.getByLabelText("Nome do canal").props.value).toBe("geral");
    await type("Nome do canal", "avisos");
    await type("Tópico (opcional)", "");
    await tap("Salvar canal");
    expect(bodyOf("PATCH", "/channels/c1")).toEqual({ name: "avisos", topic: null });
    expect(screen.getByText("# avisos")).toBeTruthy();
  });

  test("editar: tornar privado exige escolher quem fica (member_ids vai junto)", async () => {
    serve();
    await show();
    await tap("Editar canal geral");
    await tap("Canal privado");
    await press("Incluir @bia");
    await tap("Salvar canal");
    expect(bodyOf("PATCH", "/channels/c1")).toEqual({ visibility: "private", member_ids: ["u2"] });
  });

  test("editar: tornar um canal privado público envia só a visibilidade", async () => {
    serve({ channels: [channel({ id: "c2", name: "segredo", visibility: "private" })] });
    await show();
    await tap("Editar canal segredo");
    await tap("Canal público");
    await tap("Salvar canal");
    expect(bodyOf("PATCH", "/channels/c2")).toEqual({ visibility: "public" });
  });

  test("editar um canal privado sem trocar a visibilidade não manda visibility nem member_ids", async () => {
    serve({ channels: [channel({ id: "c2", name: "segredo", visibility: "private" })] });
    await show();
    await tap("Editar canal segredo");
    await type("Nome do canal", "segredos");
    await tap("Salvar canal");
    expect(bodyOf("PATCH", "/channels/c2")).toEqual({ name: "segredos" });
  });

  test("apagar canal: admin, com dois toques", async () => {
    serve({ channels: [channel(), channel({ id: "c2", name: "dúvidas" })] });
    await show();
    await tap("Apagar canal geral");
    expect(calls("DELETE", "/channels/c1")).toHaveLength(0);
    expect(screen.getByText("Apagar o canal geral e as mensagens dele?")).toBeTruthy();
    await tap("Confirmar exclusão");
    expect(calls("DELETE", "/channels/c1")).toHaveLength(1);
    expect(screen.queryByText("# geral")).toBeNull();
  });

  test("Cancelar na confirmação não apaga", async () => {
    serve();
    await show();
    await tap("Apagar canal geral");
    await tap("Cancelar");
    expect(has("Confirmar exclusão")).toBe(false);
    expect(calls("DELETE", "/channels/c1")).toHaveLength(0);
  });

  test("último canal (409) mostra o motivo", async () => {
    serve();
    world.fail["DELETE /channels/c1"] = new ApiError(409, "A comunidade precisa de pelo menos um canal");
    await show();
    await tap("Apagar canal geral");
    await tap("Confirmar exclusão");
    expect(screen.getByText("A comunidade precisa de pelo menos um canal.")).toBeTruthy();
    expect(screen.getByText("# geral")).toBeTruthy();
  });

  test("nome e tópico com HTML aparecem como texto", async () => {
    serve({ channels: [channel({ name: SCRIPT, topic: SCRIPT })] });
    await show();
    expect(screen.getByText(`# ${SCRIPT}`)).toBeTruthy();
    expect(screen.getByText(SCRIPT)).toBeTruthy();
  });
});

describe("membros de canal privado", () => {
  const priv = () => channel({ id: "c2", name: "segredo", visibility: "private", topic: null });

  test("canal público não tem lista de membros", async () => {
    serve();
    await show();
    expect(has("Membros do canal geral")).toBe(false);
  });

  test("lista, adiciona e remove", async () => {
    serve({ channels: [priv()], channelMembers: { c2: [person({ id: "u2", username: "bia", display_name: "Bia Lima" })] } });
    await show();
    await tap("Membros do canal segredo");
    expect(screen.getByText("Bia Lima")).toBeTruthy();
    // Quem já está no canal não aparece para adicionar; os outros membros da comunidade sim.
    expect(has("Adicionar @bia")).toBe(false);
    await tap("Adicionar @leo");
    expect(calls("PUT", "/channels/c2/members/u3")).toHaveLength(1);
    await tap("Remover @bia do canal");
    expect(calls("DELETE", "/channels/c2/members/u2")).toHaveLength(1);
    // Saiu do canal, mas continua na comunidade: agora pode ser adicionada de volta.
    expect(has("Remover @bia do canal")).toBe(false);
    expect(has("Adicionar @bia")).toBe(true);
  });

  test("o moderador que se tira do canal pede confirmação e o canal some da lista", async () => {
    serve({
      detail: as("moderator"),
      channels: [channel(), priv()],
      channelMembers: { c2: [person({ id: "u1", username: "ana", display_name: "Ana" })] },
    });
    await show();
    await tap("Membros do canal segredo");
    await tap("Sair do canal");
    expect(calls("DELETE", "/channels/c2/members/u1")).toHaveLength(0);
    await tap("Confirmar saída do canal");
    expect(calls("DELETE", "/channels/c2/members/u1")).toHaveLength(1);
    expect(screen.queryByText("# segredo")).toBeNull();
    expect(screen.getByText("# geral")).toBeTruthy();
  });

  test("erro da API aparece como texto", async () => {
    serve({ channels: [priv()], channelMembers: { c2: [person({ id: "u2", username: "bia", display_name: "Bia Lima" })] } });
    world.fail["PUT /channels/c2/members/u3"] = new ApiError(404, "Membro nao encontrado");
    await show();
    await tap("Membros do canal segredo");
    await tap("Adicionar @leo");
    expect(screen.getByText("Isto não está mais disponível.")).toBeTruthy();
  });
});

// --- Banidos ---------------------------------------------------------------------------------------

describe("banidos", () => {
  test("admin desbana e a pessoa sai da lista", async () => {
    serve({ bans: [person(), person({ id: "u8", username: "edu", display_name: "Edu" })] });
    await show();
    await tap("Desbanir Dani Souza");
    expect(calls("DELETE", "/communities/k1/bans/u7")).toHaveLength(1);
    expect(screen.queryByText("Dani Souza")).toBeNull();
    expect(screen.getByText("Edu")).toBeTruthy();
  });

  test("lista vazia", async () => {
    serve();
    await show();
    expect(screen.getByText("Ninguém foi banido.")).toBeTruthy();
  });

  test("moderador só lê a lista e vê por que não desbane", async () => {
    serve({ detail: as("moderator"), bans: [person()] });
    await show();
    expect(screen.getByText("Dani Souza")).toBeTruthy();
    expect(has("Desbanir Dani Souza")).toBe(false);
    expect(screen.getByText("Só um administrador pode desbanir.")).toBeTruthy();
  });

  test("erro na leitura com Tentar de novo", async () => {
    serve({ bans: [person()] });
    world.fail["GET /communities/k1/bans"] = new ApiError(403, "So a moderacao da comunidade pode fazer isso");
    await show();
    expect(screen.getByText("Não foi possível carregar. Tente de novo.")).toBeTruthy();
    delete world.fail["GET /communities/k1/bans"];
    await tap("Tentar de novo");
    expect(screen.getByText("Dani Souza")).toBeTruthy();
  });
});

// --- Sair e apagar ---------------------------------------------------------------------------------

describe("sair da comunidade", () => {
  test("dois toques e depois volta para a lista", async () => {
    serve({ detail: as("moderator") });
    await show();
    await tap("Sair da comunidade");
    expect(calls("DELETE", "/communities/k1/membership")).toHaveLength(0);
    await tap("Confirmar saída");
    expect(calls("DELETE", "/communities/k1/membership")).toHaveLength(1);
    expect(mockRouter.dismissTo).toHaveBeenCalledWith("/comunidades");
  });

  test("Cancelar não sai", async () => {
    serve({ detail: as("moderator") });
    await show();
    await tap("Sair da comunidade");
    await tap("Cancelar");
    expect(has("Confirmar saída")).toBe(false);
    expect(calls("DELETE", "/communities/k1/membership")).toHaveLength(0);
  });

  test("último admin: texto do 409 e atalho para promover; depois de promover, sai", async () => {
    serve();
    world.fail["DELETE /communities/k1/membership"] = new ApiError(409, "Transfira a administracao ou apague a comunidade");
    await show();
    await tap("Sair da comunidade");
    await tap("Confirmar saída");
    expect(screen.getByText("Transfira a administração ou apague a comunidade.")).toBeTruthy();
    expect(mockRouter.dismissTo).not.toHaveBeenCalled();
    await tap("Promover outro administrador");
    // Só quem pode virar admin: ela mesma e quem já é admin não aparecem.
    expect(has("Promover @ana")).toBe(false);
    expect(has("Promover @bia")).toBe(true);
    expect(has("Promover @leo")).toBe(true);
    await tap("Promover @bia");
    expect(bodyOf("PUT", "/communities/k1/members/u2/role")).toEqual({ role: "admin" });
    expect(screen.getByText("@bia agora é administrador. Você já pode sair.")).toBeTruthy();
    expect(screen.queryByText("Transfira a administração ou apague a comunidade.")).toBeNull();
    // Agora a API deixa sair.
    delete world.fail["DELETE /communities/k1/membership"];
    await tap("Sair da comunidade");
    await tap("Confirmar saída");
    expect(mockRouter.dismissTo).toHaveBeenCalledWith("/comunidades");
  });

  test("o atalho de promover só aparece para o administrador", async () => {
    serve({ detail: as("moderator") });
    world.fail["DELETE /communities/k1/membership"] = new ApiError(500, "Erro 500");
    await show();
    await tap("Sair da comunidade");
    await tap("Confirmar saída");
    expect(screen.getByText("Não foi possível concluir. Tente de novo.")).toBeTruthy();
    expect(has("Promover outro administrador")).toBe(false);
  });

  test("Fechar esconde a lista de quem promover", async () => {
    serve();
    world.fail["DELETE /communities/k1/membership"] = new ApiError(409, "Transfira a administracao ou apague a comunidade");
    await show();
    await tap("Sair da comunidade");
    await tap("Confirmar saída");
    await tap("Promover outro administrador");
    await tap("Fechar");
    expect(has("Promover @bia")).toBe(false);
  });

  test("erro ao promover mostra o texto e a lista continua", async () => {
    serve();
    world.fail["DELETE /communities/k1/membership"] = new ApiError(409, "Transfira a administracao ou apague a comunidade");
    world.fail["PUT /communities/k1/members/u2/role"] = new ApiError(404, "Membro nao encontrado");
    await show();
    await tap("Sair da comunidade");
    await tap("Confirmar saída");
    await tap("Promover outro administrador");
    await tap("Promover @bia");
    expect(screen.getByText("Isto não está mais disponível.")).toBeTruthy();
    expect(has("Promover @leo")).toBe(true);
  });
});

describe("apagar comunidade", () => {
  test("pede dois toques e o nome digitado exatamente", async () => {
    serve();
    await show();
    await tap("Apagar comunidade");
    expect(calls("DELETE", "/communities/k1")).toHaveLength(0);
    const final = () => screen.getByRole("button", { name: "Apagar para sempre" });
    expect(isDisabled(final())).toBe(true);
    await type("Nome da comunidade", "enem 2027");
    expect(isDisabled(final())).toBe(true);
    await type("Nome da comunidade", "ENEM 202");
    expect(isDisabled(final())).toBe(true);
    await fireEvent.press(final());
    await settle();
    expect(calls("DELETE", "/communities/k1")).toHaveLength(0);
    await type("Nome da comunidade", "ENEM 2027");
    expect(isDisabled(final())).toBe(false);
    await tap("Apagar para sempre");
    expect(calls("DELETE", "/communities/k1")).toHaveLength(1);
    expect(mockRouter.dismissTo).toHaveBeenCalledWith("/comunidades");
  });

  test("dois toques no botão final mandam um DELETE só", async () => {
    serve();
    await show();
    await tap("Apagar comunidade");
    await type("Nome da comunidade", "ENEM 2027");
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const base = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path === "/communities/k1" && init?.method === "DELETE") await held;
      return base(path, init);
    });
    await press("Apagar para sempre");
    await press("Apagar para sempre");
    await act(async () => release());
    await settle();
    expect(calls("DELETE", "/communities/k1")).toHaveLength(1);
  });

  test("Cancelar desfaz o pedido", async () => {
    serve();
    await show();
    await tap("Apagar comunidade");
    await tap("Cancelar exclusão");
    expect(has("Apagar para sempre")).toBe(false);
    expect(has("Apagar comunidade")).toBe(true);
  });

  test("erro da API aparece e a tela continua", async () => {
    serve();
    world.fail["DELETE /communities/k1"] = new ApiError(403, "So um administrador da comunidade pode fazer isso");
    await show();
    await tap("Apagar comunidade");
    await type("Nome da comunidade", "ENEM 2027");
    await tap("Apagar para sempre");
    expect(screen.getByText("So um administrador da comunidade pode fazer isso")).toBeTruthy();
    expect(mockRouter.dismissTo).not.toHaveBeenCalled();
  });

  test("nome com HTML exige o mesmo texto, que não é interpretado", async () => {
    serve({ detail: as("admin", { name: SCRIPT }) });
    await show();
    await tap("Apagar comunidade");
    expect(screen.getByText(`Digite ${SCRIPT} para confirmar.`)).toBeTruthy();
    await type("Nome da comunidade", SCRIPT);
    expect(isDisabled(screen.getByRole("button", { name: "Apagar para sempre" }))).toBe(false);
  });
});
