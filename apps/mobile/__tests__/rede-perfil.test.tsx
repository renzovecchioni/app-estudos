import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";

import { ApiError, api } from "@/api/client";
import type { Me, PersonOut, PostOut, PublicProfile } from "@/api/types";
import BloqueadosScreen from "@/app/(tabs)/voce/bloqueados";
import EditarPerfilScreen from "@/app/(tabs)/voce/editar-perfil";
import PedidosScreen from "@/app/(tabs)/rede/pedidos";
import PerfilScreen from "@/app/(tabs)/rede/perfil/[username]";
import { PrivateProfileNotice } from "@/features/rede/PrivateProfileNotice";
import * as upload from "@/lib/upload";

import { socialKeys } from "@/api/social";
import { focusScreen, renderScreen } from "./helpers/render";

const mockRouter = { replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
let mockParams: { username?: string } = { username: "bia" };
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
jest.mock("@/lib/upload", () => ({
  ...jest.requireActual("@/lib/upload"),
  pickImage: jest.fn(),
}));

const apiMock = api as jest.Mock;
const pickImage = upload.pickImage as jest.Mock;

const MINOR_TEXT = "Disponível para maiores de 18 anos com data de nascimento informada";

const meOf = (over: Partial<Me> = {}): Me => ({
  id: "u1",
  email: "ana@secreta.com",
  birth_date: "2000-01-01",
  username: "ana",
  display_name: "Ana",
  bio: null,
  timezone: "America/Sao_Paulo",
  profile_visibility: "private",
  avatar_file_id: null,
  interests: [],
  is_restricted_minor: false,
  ...over,
});

const profileOf = (over: Partial<PublicProfile> = {}, rel: Partial<PublicProfile["relationship"]> = {}): PublicProfile => ({
  id: "u2",
  username: "bia",
  display_name: "Bia Lima",
  bio: "Estudo <b>física</b> e cálculo",
  avatar_file_id: null,
  interests: ["Física", "Cálculo"],
  followers_count: 12,
  following_count: 3,
  posts_count: 2,
  visibility: "public",
  relationship: { following: "none", follows_me: false, blocked_by_me: false, is_self: false, ...rel },
  ...over,
});

const postOf = (id: string, title: string): PostOut => ({
  id,
  author: { id: "u2", username: "bia", display_name: "Bia Lima", avatar_file_id: null },
  kind: "text",
  title,
  body: "corpo",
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
});

type State = {
  me: Me;
  profile: PublicProfile | ApiError;
  posts: PostOut[];
  requests: PersonOut[];
  blocks: PersonOut[];
  /** Erros que o servidor devolve por rota ("MÉTODO caminho"). */
  fail: Record<string, ApiError>;
};
let state: State;

const person = (id: string, username: string | null, display_name: string | null): PersonOut => ({
  id,
  username,
  display_name,
});

function serve() {
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: any }) => {
    const method = init?.method ?? "GET";
    const key = `${method} ${path}`;
    if (state.fail[key]) throw state.fail[key];
    if (key === "GET /me") return state.me;
    if (key === "PATCH /me") {
      state.me = { ...state.me, ...init!.body };
      return state.me;
    }
    if (key === "PUT /me/avatar") {
      state.me = { ...state.me, avatar_file_id: init!.body.file_id };
      return state.me;
    }
    if (key === "POST /files") return { id: "f-novo", mime: "image/png", size_bytes: 10 };
    if (method === "DELETE" && path.startsWith("/files/")) return undefined;
    if (method === "GET" && /^\/files\/[^/]+\/link$/.test(path)) return { path: `/x${path}`, expires_in: 300 };
    if (key === "GET /profiles/bia") {
      if (state.profile instanceof ApiError) throw state.profile;
      return state.profile;
    }
    if (key === "GET /profiles/ana") return { ...profileOf({ id: "u1", username: "ana", display_name: "Ana" }, { is_self: true }) };
    if (key === "GET /profiles/bia/posts") return { items: state.posts, next_cursor: null };
    if (key === "GET /profiles/ana/posts") return { items: [], next_cursor: null };
    if (key === "PUT /profiles/bia/follow" || key === "DELETE /profiles/bia/follow") {
      const p = state.profile as PublicProfile;
      const following = method === "DELETE" ? "none" : p.visibility === "public" ? "accepted" : "pending";
      state.profile = { ...p, relationship: { ...p.relationship, following } };
      return method === "DELETE" ? undefined : { status: following };
    }
    if (key === "GET /follow-requests") return [...state.requests];
    const answer = /^POST \/follow-requests\/([^/]+)\/(accept|reject)$/.exec(key);
    if (answer) {
      state.requests = state.requests.filter((r) => r.id !== answer[1]);
      return undefined;
    }
    if (key === "GET /blocks") return [...state.blocks];
    const unblock = /^DELETE \/blocks\/([^/]+)$/.exec(key);
    if (unblock) {
      state.blocks = state.blocks.filter((b) => b.id !== unblock[1]);
      return undefined;
    }
    if (/^PUT \/blocks\/[^/]+$/.test(key)) return undefined;
    if (key === "POST /reports") return { status: "received" };
    throw new Error(`rota inesperada ${key}`);
  });
}

const callsTo = (method: string, path: string) =>
  apiMock.mock.calls.filter(([p, i]) => p === path && (i?.method ?? "GET") === method);

beforeEach(() => {
  apiMock.mockReset();
  pickImage.mockReset();
  Object.values(mockRouter).forEach((f) => f.mockReset());
  mockRouter.canGoBack.mockReturnValue(true);
  mockParams = { username: "bia" };
  state = {
    me: meOf(),
    profile: profileOf(),
    posts: [postOf("p1", "Primeira"), postOf("p2", "Segunda")],
    requests: [],
    blocks: [],
    fail: {},
  };
  serve();
});

const button = (name: string | RegExp) => screen.getByRole("button", { name });

// --- perfil de outra pessoa ----------------------------------------------------------------------

describe("perfil público: botão de seguir", () => {
  test("Seguir (perfil público) chama PUT e passa a mostrar Seguindo", async () => {
    await renderScreen(<PerfilScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Seguir" }));
    await waitFor(() => expect(callsTo("PUT", "/profiles/bia/follow")).toHaveLength(1));
    expect(await screen.findByRole("button", { name: "Seguindo" })).toBeTruthy();
  });

  test("Pedir para seguir (perfil só para seguidores) chama PUT e passa a mostrar o pedido enviado", async () => {
    state.profile = profileOf({ visibility: "followers" });
    await renderScreen(<PerfilScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Pedir para seguir" }));
    await waitFor(() => expect(callsTo("PUT", "/profiles/bia/follow")).toHaveLength(1));
    expect(await screen.findByRole("button", { name: "Pedido enviado — cancelar" })).toBeTruthy();
  });

  test("Pedido enviado — cancelar chama DELETE e volta a oferecer o pedido", async () => {
    state.profile = profileOf({ visibility: "followers" }, { following: "pending" });
    await renderScreen(<PerfilScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Pedido enviado — cancelar" }));
    await waitFor(() => expect(callsTo("DELETE", "/profiles/bia/follow")).toHaveLength(1));
    expect(await screen.findByRole("button", { name: "Pedir para seguir" })).toBeTruthy();
  });

  test("Seguindo: o toque deixa de seguir (DELETE)", async () => {
    state.profile = profileOf({}, { following: "accepted" });
    await renderScreen(<PerfilScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Seguindo" }));
    await waitFor(() => expect(callsTo("DELETE", "/profiles/bia/follow")).toHaveLength(1));
    expect(await screen.findByRole("button", { name: "Seguir" })).toBeTruthy();
  });

  test("erro do servidor ao seguir aparece como mensagem e o botão continua", async () => {
    state.fail["PUT /profiles/bia/follow"] = new ApiError(429, "Muitas requisicoes");
    await renderScreen(<PerfilScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Seguir" }));
    expect(await screen.findByText("Muitas requisicoes")).toBeTruthy();
    expect(button("Seguir")).toBeTruthy();
  });

  test("quem não pode participar vê o aviso e nenhum botão de seguir", async () => {
    state.me = meOf({ birth_date: null, is_restricted_minor: true });
    await renderScreen(<PerfilScreen />);
    await screen.findByRole("header", { name: "Bia Lima" });
    await screen.findByText(/Para publicar, comentar e seguir/);
    expect(screen.queryByRole("button", { name: "Seguir" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pedir para seguir" })).toBeNull();
  });
});

describe("perfil público: quem deixou de participar", () => {
  test.each([
    ["accepted", "public", "Seguindo"],
    ["pending", "followers", "Pedido enviado — cancelar"],
  ] as const)("com seguimento %s ainda pode desfazer, mesmo sem username", async (following, visibility, label) => {
    state.me = meOf({ username: null });
    state.profile = profileOf({ visibility }, { following });
    await renderScreen(<PerfilScreen />);
    await screen.findByText(/Para publicar, comentar e seguir/);
    await fireEvent.press(await screen.findByRole("button", { name: label }));
    await waitFor(() => expect(callsTo("DELETE", "/profiles/bia/follow")).toHaveLength(1));
    // Desfeito, não há como seguir de novo sem participar.
    await waitFor(() => expect(screen.queryByRole("button", { name: label })).toBeNull());
    expect(screen.queryByRole("button", { name: /^(Seguir|Pedir para seguir)$/ })).toBeNull();
  });
});

describe("perfil público: conteúdo", () => {
  test("mostra nome, @usuario, contagens do servidor, interesses e bio como texto puro", async () => {
    await renderScreen(<PerfilScreen />);
    expect(await screen.findByRole("header", { name: "Bia Lima" })).toBeTruthy();
    expect(screen.getByText("@bia")).toBeTruthy();
    expect(screen.getByText("12 seguidores")).toBeTruthy();
    expect(screen.getByText("3 seguindo")).toBeTruthy();
    expect(screen.getByText("2 publicações")).toBeTruthy();
    expect(screen.getByText("Física")).toBeTruthy();
    expect(screen.getByText("Cálculo")).toBeTruthy();
    expect(screen.getByText("Estudo <b>física</b> e cálculo")).toBeTruthy();
  });

  test("no singular: 1 seguidor, 1 publicação", async () => {
    state.profile = profileOf({ followers_count: 1, posts_count: 1 });
    await renderScreen(<PerfilScreen />);
    expect(await screen.findByText("1 seguidor")).toBeTruthy();
    expect(screen.getByText("1 publicação")).toBeTruthy();
  });

  test("lista as publicações do perfil", async () => {
    await renderScreen(<PerfilScreen />);
    expect(await screen.findByText("Primeira")).toBeTruthy();
    expect(screen.getByText("Segunda")).toBeTruthy();
    expect(callsTo("GET", "/profiles/bia/posts")).toHaveLength(1);
  });

  test("perfil sem publicações mostra o vazio", async () => {
    state.posts = [];
    state.profile = profileOf({ posts_count: 0 });
    await renderScreen(<PerfilScreen />);
    expect(await screen.findByText("Nenhuma publicação ainda")).toBeTruthy();
  });

  test("perfil só para seguidores, sem seguimento aceito: avisa e nem pede as publicações", async () => {
    state.profile = profileOf({ visibility: "followers" });
    await renderScreen(<PerfilScreen />);
    expect(await screen.findByText("Siga para ver as publicações")).toBeTruthy();
    expect(screen.queryByText("Primeira")).toBeNull();
    expect(callsTo("GET", "/profiles/bia/posts")).toHaveLength(0);
  });

  test("perfil só para seguidores com seguimento aceito mostra as publicações", async () => {
    state.profile = profileOf({ visibility: "followers" }, { following: "accepted" });
    await renderScreen(<PerfilScreen />);
    expect(await screen.findByText("Primeira")).toBeTruthy();
    expect(screen.queryByText("Siga para ver as publicações")).toBeNull();
  });

  test("não mostra e-mail, nascimento nem estatísticas de desempenho de outra pessoa", async () => {
    await renderScreen(<PerfilScreen />);
    await screen.findByRole("header", { name: "Bia Lima" });
    await screen.findByRole("button", { name: "Seguir" });
    expect(screen.queryByText(/ana@secreta\.com/)).toBeNull();
    expect(screen.queryByText(/nascimento|01\/01\/2000|2000-01-01/i)).toBeNull();
    expect(screen.queryByText(/acerto|horas|sequência|min\b/i)).toBeNull();
    const paths = apiMock.mock.calls.map(([p]) => String(p));
    expect(paths.some((p) => /^\/(stats|learn|activity|study)/.test(p))).toBe(false);
  });
});

describe("perfil público: estados", () => {
  test("404 mostra a mensagem neutra, sem botões de ação nem lista", async () => {
    state.profile = new ApiError(404, "Perfil nao encontrado");
    await renderScreen(<PerfilScreen />);
    expect(await screen.findByText("Perfil não encontrado")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Seguir" })).toBeNull();
    expect(screen.queryByLabelText("Menu do perfil")).toBeNull();
    expect(callsTo("GET", "/profiles/bia/posts")).toHaveLength(0);
  });

  test("perfil que deixou de ser visível depois de aberto some da tela e do cache", async () => {
    const { client } = await renderScreen(<PerfilScreen />);
    await screen.findByRole("header", { name: "Bia Lima" });
    await screen.findByText("Primeira");
    state.profile = new ApiError(404, "Perfil nao encontrado");
    await act(async () => client.invalidateQueries({ queryKey: socialKeys.profile("bia") }));
    expect(await screen.findByText("Perfil não encontrado")).toBeTruthy();
    expect(screen.queryByRole("header", { name: "Bia Lima" })).toBeNull();
    expect(screen.queryByText("Primeira")).toBeNull();
    expect(screen.queryByLabelText("Menu do perfil")).toBeNull();
    expect(client.getQueryData(socialKeys.profile("bia"))).toBeUndefined();
  });

  test("erro de servidor oferece tentar de novo, que relê o perfil", async () => {
    state.profile = new ApiError(500, "Erro 500");
    await renderScreen(<PerfilScreen />);
    // o erro 500 é repetido uma vez antes de aparecer
    await fireEvent.press(await screen.findByText("Tentar de novo", {}, { timeout: 4000 }));
    await waitFor(() => expect(callsTo("GET", "/profiles/bia").length).toBeGreaterThan(2));
  });

  test("Voltar sai da tela; sem tela anterior vai para a Rede", async () => {
    state.profile = new ApiError(404, "Perfil nao encontrado");
    await renderScreen(<PerfilScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Voltar" }));
    expect(mockRouter.back).toHaveBeenCalled();
    mockRouter.canGoBack.mockReturnValue(false);
    await fireEvent.press(screen.getByRole("button", { name: "Voltar" }));
    expect(mockRouter.replace).toHaveBeenCalledWith("/rede");
  });
});

describe("perfil público: o próprio perfil", () => {
  test("não há botão de seguir nem menu; há Editar perfil", async () => {
    mockParams = { username: "ana" };
    await renderScreen(<PerfilScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Editar perfil" }));
    expect(mockRouter.push).toHaveBeenCalledWith("/voce/editar-perfil");
    expect(screen.queryByRole("button", { name: /Seguir|Seguindo|Pedir para seguir/ })).toBeNull();
    expect(screen.queryByLabelText("Menu do perfil")).toBeNull();
  });
});

describe("perfil público: menu", () => {
  test("Denunciar envia a denúncia do usuário", async () => {
    await renderScreen(<PerfilScreen />);
    await fireEvent.press(await screen.findByLabelText("Menu do perfil"));
    await fireEvent.press(button("Denunciar"));
    await fireEvent.press(button("Spam"));
    await fireEvent.press(button("Enviar denúncia"));
    await waitFor(() => expect(callsTo("POST", "/reports")).toHaveLength(1));
    expect(callsTo("POST", "/reports")[0][1].body).toEqual({ target_type: "user", target_id: "u2", reason: "spam" });
    expect(await screen.findByText("Denúncia enviada")).toBeTruthy();
    expect(screen.getByText("Recebemos o seu aviso.")).toBeTruthy();
    expect(screen.queryByText(/equipe|analis|prazo|retorn/i)).toBeNull();
  });

  test("Bloquear pede confirmação, chama PUT /blocks/{id} e sai da tela", async () => {
    await renderScreen(<PerfilScreen />);
    await fireEvent.press(await screen.findByLabelText("Menu do perfil"));
    await fireEvent.press(button("Bloquear @bia"));
    expect(callsTo("PUT", "/blocks/u2")).toHaveLength(0);
    await fireEvent.press(button("Confirmar bloqueio"));
    await waitFor(() => expect(callsTo("PUT", "/blocks/u2")).toHaveLength(1));
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
  });
});

// --- pedidos de seguir -----------------------------------------------------------------------------

describe("pedidos de seguimento", () => {
  beforeEach(() => {
    state.requests = [person("u3", "caio", "Caio Reis"), person("u4", "dani", null)];
  });

  test("lista quem pediu, com nome e @usuario", async () => {
    await renderScreen(<PedidosScreen />);
    expect(await screen.findByText("Caio Reis")).toBeTruthy();
    expect(screen.getByText("@caio")).toBeTruthy();
    expect(screen.getByText("@dani")).toBeTruthy();
  });

  test("com a tela aberta, um pedido novo aparece e um que sumiu do servidor deixa a lista ao voltar ao foco", async () => {
    await renderScreen(<PedidosScreen />);
    expect(await screen.findByText("Caio Reis")).toBeTruthy();
    state.requests = [...state.requests, person("u5", "edu", "Edu Lima")];
    await focusScreen();
    expect(await screen.findByText("Edu Lima")).toBeTruthy();
    state.requests = [];
    await focusScreen();
    expect(await screen.findByText("Nenhum pedido")).toBeTruthy();
    expect(screen.queryByText("Caio Reis")).toBeNull();
  });

  test("Aceitar chama POST accept e tira o pedido da lista", async () => {
    await renderScreen(<PedidosScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Aceitar Caio Reis" }));
    await waitFor(() => expect(callsTo("POST", "/follow-requests/u3/accept")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText("Caio Reis")).toBeNull());
    expect(screen.getByText("@dani")).toBeTruthy();
  });

  test("Recusar chama POST reject e tira o pedido da lista", async () => {
    await renderScreen(<PedidosScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Recusar @dani" }));
    await waitFor(() => expect(callsTo("POST", "/follow-requests/u4/reject")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText("@dani")).toBeNull());
    expect(screen.getByText("Caio Reis")).toBeTruthy();
  });

  test("erro ao responder aparece como mensagem e o pedido continua", async () => {
    state.fail["POST /follow-requests/u3/accept"] = new ApiError(429, "Muitas requisicoes");
    await renderScreen(<PedidosScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Aceitar Caio Reis" }));
    expect(await screen.findByText("Muitas requisicoes")).toBeTruthy();
    expect(screen.getByText("Caio Reis")).toBeTruthy();
  });

  test("sem pedidos mostra o vazio", async () => {
    state.requests = [];
    await renderScreen(<PedidosScreen />);
    expect(await screen.findByText("Nenhum pedido")).toBeTruthy();
  });

  test("falha ao carregar oferece tentar de novo", async () => {
    state.fail["GET /follow-requests"] = new ApiError(500, "Erro 500");
    await renderScreen(<PedidosScreen />);
    await fireEvent.press(await screen.findByText("Tentar de novo", {}, { timeout: 4000 }));
    await waitFor(() => expect(callsTo("GET", "/follow-requests").length).toBeGreaterThan(2));
  });
});

// --- bloqueados -------------------------------------------------------------------------------------

describe("bloqueados", () => {
  beforeEach(() => {
    state.blocks = [person("u5", "edu", "Edu Dias"), person("u6", null, null)];
  });

  test("lista os bloqueados e desbloqueia", async () => {
    await renderScreen(<BloqueadosScreen />);
    expect(await screen.findByText("Edu Dias")).toBeTruthy();
    expect(screen.getByText("@edu")).toBeTruthy();
    await fireEvent.press(button("Desbloquear Edu Dias"));
    await waitFor(() => expect(callsTo("DELETE", "/blocks/u5")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText("Edu Dias")).toBeNull());
    expect(screen.getByText("Usuário")).toBeTruthy();
  });

  test("erro ao desbloquear aparece como mensagem", async () => {
    state.fail["DELETE /blocks/u5"] = new ApiError(500, "Erro 500");
    await renderScreen(<BloqueadosScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Desbloquear Edu Dias" }));
    expect(await screen.findByText("Não foi possível concluir. Tente de novo.")).toBeTruthy();
    expect(screen.getByText("Edu Dias")).toBeTruthy();
  });

  test("sem bloqueios mostra o vazio", async () => {
    state.blocks = [];
    await renderScreen(<BloqueadosScreen />);
    expect(await screen.findByText("Ninguém bloqueado")).toBeTruthy();
  });
});

// --- editar perfil: interesses, visibilidade e foto ------------------------------------------------

describe("editar perfil: interesses", () => {
  test("adiciona interesses, mostra o contador e salva a lista", async () => {
    await renderScreen(<EditarPerfilScreen />);
    expect(await screen.findByText("0/5 interesses")).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Novo interesse"), "  Física ");
    await fireEvent.press(button("Adicionar interesse"));
    await fireEvent.changeText(screen.getByLabelText("Novo interesse"), "Cálculo");
    await fireEvent.press(button("Adicionar interesse"));
    expect(screen.getByText("2/5 interesses")).toBeTruthy();
    await fireEvent.press(button("Salvar"));
    await waitFor(() => expect(callsTo("PATCH", "/me")).toHaveLength(1));
    expect(callsTo("PATCH", "/me")[0][1].body).toEqual({ interests: ["Física", "Cálculo"] });
  });

  test("o 6º interesse é recusado na tela e não entra na lista", async () => {
    state.me = meOf({ interests: ["a1", "a2", "a3", "a4", "a5"] });
    await renderScreen(<EditarPerfilScreen />);
    expect(await screen.findByText("5/5 interesses")).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Novo interesse"), "sexto");
    await fireEvent.press(button("Adicionar interesse"));
    expect(screen.getByText("Máximo de 5 interesses.")).toBeTruthy();
    expect(screen.queryByText("sexto")).toBeNull();
    expect(screen.getByText("5/5 interesses")).toBeTruthy();
  });

  test("remove um interesse e salva sem ele", async () => {
    state.me = meOf({ interests: ["Física", "Cálculo"] });
    await renderScreen(<EditarPerfilScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Remover interesse Física" }));
    expect(screen.getByText("1/5 interesses")).toBeTruthy();
    await fireEvent.press(button("Salvar"));
    await waitFor(() => expect(callsTo("PATCH", "/me")).toHaveLength(1));
    expect(callsTo("PATCH", "/me")[0][1].body).toEqual({ interests: ["Cálculo"] });
  });

  test("recusa repetido (sem diferenciar caixa) e texto com mais de 30 caracteres", async () => {
    state.me = meOf({ interests: ["Física"] });
    await renderScreen(<EditarPerfilScreen />);
    await fireEvent.changeText(await screen.findByLabelText("Novo interesse"), "física");
    await fireEvent.press(button("Adicionar interesse"));
    expect(screen.getByText("Esse interesse já está na lista.")).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Novo interesse"), "x".repeat(31));
    await fireEvent.press(button("Adicionar interesse"));
    expect(screen.getByText("Cada interesse tem até 30 caracteres.")).toBeTruthy();
    expect(screen.getByText("1/5 interesses")).toBeTruthy();
  });
});

describe("editar perfil: visibilidade", () => {
  test("escolher Público envia profile_visibility e a tela mostra a opção marcada", async () => {
    await renderScreen(<EditarPerfilScreen />);
    const privado = await screen.findByRole("radio", { name: "Privado" });
    expect(privado.props.accessibilityState.checked).toBe(true);
    await fireEvent.press(screen.getByRole("radio", { name: "Público" }));
    expect(screen.getByRole("radio", { name: "Público" }).props.accessibilityState.checked).toBe(true);
    await fireEvent.press(button("Salvar"));
    await waitFor(() => expect(callsTo("PATCH", "/me")).toHaveLength(1));
    expect(callsTo("PATCH", "/me")[0][1].body).toEqual({ profile_visibility: "public" });
  });

  test("Só seguidores envia followers", async () => {
    await renderScreen(<EditarPerfilScreen />);
    await fireEvent.press(await screen.findByRole("radio", { name: "Só seguidores" }));
    await fireEvent.press(button("Salvar"));
    await waitFor(() => expect(callsTo("PATCH", "/me")).toHaveLength(1));
    expect(callsTo("PATCH", "/me")[0][1].body).toEqual({ profile_visibility: "followers" });
  });

  test("menor restrito vê Só seguidores e Público desabilitados, com o texto da regra", async () => {
    state.me = meOf({ birth_date: "2012-05-01", is_restricted_minor: true });
    await renderScreen(<EditarPerfilScreen />);
    const followers = await screen.findByRole("radio", { name: "Só seguidores" });
    expect(followers.props.accessibilityState.disabled).toBe(true);
    expect(screen.getByRole("radio", { name: "Público" }).props.accessibilityState.disabled).toBe(true);
    expect(screen.getByRole("radio", { name: "Privado" }).props.accessibilityState.disabled).toBeFalsy();
    expect(screen.getAllByText(MINOR_TEXT).length).toBeGreaterThanOrEqual(1);
    await fireEvent.press(followers);
    await fireEvent.press(screen.getByRole("radio", { name: "Público" }));
    expect(screen.getByRole("radio", { name: "Privado" }).props.accessibilityState.checked).toBe(true);
  });

  test("sem data de nascimento vale a mesma regra do menor", async () => {
    state.me = meOf({ birth_date: null, is_restricted_minor: true });
    await renderScreen(<EditarPerfilScreen />);
    expect((await screen.findByRole("radio", { name: "Público" })).props.accessibilityState.disabled).toBe(true);
    expect(screen.getAllByText(MINOR_TEXT).length).toBeGreaterThanOrEqual(1);
  });

  test("o servidor é a regra: o 403 do PATCH aparece como mensagem e a tela não fecha", async () => {
    state.fail["PATCH /me"] = new ApiError(403, "Perfil de menor de idade permanece privado");
    await renderScreen(<EditarPerfilScreen />);
    await fireEvent.press(await screen.findByRole("radio", { name: "Público" }));
    await fireEvent.press(button("Salvar"));
    expect(await screen.findByText("Perfil de menor de idade permanece privado")).toBeTruthy();
    expect(mockRouter.back).not.toHaveBeenCalled();
  });
});

describe("editar perfil: foto", () => {
  const PICKED = { uri: "file:///tmp/foto.png", name: "foto.png", mimeType: "image/png" };
  const deleted = () => apiMock.mock.calls.filter(([, i]) => i?.method === "DELETE").map(([p]) => p);

  test("sem foto: Alterar foto sobe a imagem em /files e define a foto em PUT /me/avatar", async () => {
    pickImage.mockResolvedValue(PICKED);
    await renderScreen(<EditarPerfilScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Alterar foto" }));
    await waitFor(() => expect(callsTo("PUT", "/me/avatar")).toHaveLength(1));
    expect(callsTo("POST", "/files")).toHaveLength(1);
    expect(callsTo("PUT", "/me/avatar")[0][1].body).toEqual({ file_id: "f-novo" });
    expect(deleted()).toEqual([]); // não havia foto antes
    expect(await screen.findByRole("button", { name: "Remover foto" })).toBeTruthy();
  });

  test("trocar a foto apaga o arquivo da foto anterior (best-effort)", async () => {
    state.me = meOf({ avatar_file_id: "f-velho" });
    pickImage.mockResolvedValue(PICKED);
    await renderScreen(<EditarPerfilScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Alterar foto" }));
    await waitFor(() => expect(deleted()).toEqual(["/files/f-velho"]));
    expect(callsTo("PUT", "/me/avatar")[0][1].body).toEqual({ file_id: "f-novo" });
  });

  test("se apagar a foto anterior falhar, a tela segue normal e sem erro", async () => {
    state.me = meOf({ avatar_file_id: "f-velho" });
    state.fail["DELETE /files/f-velho"] = new ApiError(409, "Arquivo em uso");
    pickImage.mockResolvedValue(PICKED);
    await renderScreen(<EditarPerfilScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Alterar foto" }));
    await waitFor(() => expect(deleted()).toEqual(["/files/f-velho"]));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(await screen.findByRole("button", { name: "Alterar foto" })).toBeTruthy();
  });

  test("se definir a foto falhar, o arquivo recém-enviado é apagado e o erro aparece", async () => {
    state.me = meOf({ avatar_file_id: "f-velho" });
    state.fail["PUT /me/avatar"] = new ApiError(403, "Foto de perfil so para maiores de 18 anos com data de nascimento informada");
    pickImage.mockResolvedValue(PICKED);
    await renderScreen(<EditarPerfilScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Alterar foto" }));
    await waitFor(() => expect(deleted()).toEqual(["/files/f-novo"]));
    expect(
      await screen.findByText("Foto de perfil so para maiores de 18 anos com data de nascimento informada"),
    ).toBeTruthy();
    expect(deleted()).not.toContain("/files/f-velho"); // a foto antiga continua em uso
  });

  test("Remover foto limpa a foto no servidor e apaga o arquivo antigo", async () => {
    state.me = meOf({ avatar_file_id: "f-velho" });
    await renderScreen(<EditarPerfilScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Remover foto" }));
    await waitFor(() => expect(callsTo("PUT", "/me/avatar")).toHaveLength(1));
    expect(callsTo("PUT", "/me/avatar")[0][1].body).toEqual({ file_id: null });
    await waitFor(() => expect(deleted()).toEqual(["/files/f-velho"]));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Remover foto" })).toBeNull());
  });

  test("Remover foto: se o PUT falhar, o arquivo antigo NÃO é apagado", async () => {
    state.me = meOf({ avatar_file_id: "f-velho" });
    state.fail["PUT /me/avatar"] = new ApiError(500, "Erro 500");
    await renderScreen(<EditarPerfilScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Remover foto" }));
    expect(await screen.findByText("Não foi possível salvar a foto. Tente de novo.")).toBeTruthy();
    expect(deleted()).toEqual([]);
  });

  test("falha no envio mostra o motivo e não define foto", async () => {
    state.fail["POST /files"] = new ApiError(413, "Arquivo grande demais");
    pickImage.mockResolvedValue(PICKED);
    await renderScreen(<EditarPerfilScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Alterar foto" }));
    expect(await screen.findByText("Imagem maior que 10 MB.")).toBeTruthy();
    expect(callsTo("PUT", "/me/avatar")).toHaveLength(0);
  });

  test("escolher e cancelar o seletor não chama a API", async () => {
    pickImage.mockResolvedValue(null);
    await renderScreen(<EditarPerfilScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Alterar foto" }));
    expect(callsTo("POST", "/files")).toHaveLength(0);
  });

  test("menor restrito: Alterar foto fica desabilitado, com o texto da regra, e o seletor não abre", async () => {
    state.me = meOf({ birth_date: "2012-05-01", is_restricted_minor: true });
    await renderScreen(<EditarPerfilScreen />);
    const change = await screen.findByRole("button", { name: "Alterar foto" });
    expect(change.props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(change);
    expect(pickImage).not.toHaveBeenCalled();
    expect(screen.getAllByText(MINOR_TEXT).length).toBeGreaterThanOrEqual(2);
  });

  test("adulto não vê o texto da regra do menor", async () => {
    await renderScreen(<EditarPerfilScreen />);
    await screen.findByRole("button", { name: "Alterar foto" });
    expect(screen.queryByText(MINOR_TEXT)).toBeNull();
  });

  test("informar uma data que torna menor: o servidor tira a foto e o arquivo antigo é apagado", async () => {
    state.me = meOf({ avatar_file_id: "f-velho" });
    apiMock.mockImplementation(
      ((impl) => async (path: string, init?: { method?: string; body?: any }) => {
        if (path === "/me" && init?.method === "PATCH") {
          state.me = { ...state.me, ...init.body, avatar_file_id: null, is_restricted_minor: true };
          return state.me;
        }
        return impl(path, init);
      })(apiMock.getMockImplementation()!),
    );
    await renderScreen(<EditarPerfilScreen />);
    await fireEvent.changeText(await screen.findByDisplayValue("01/01/2000"), "01/01/2012");
    await fireEvent.press(button("Salvar"));
    await waitFor(() => expect(deleted()).toEqual(["/files/f-velho"]));
  });
});

// --- aviso de perfil privado ------------------------------------------------------------------------

test("o aviso de perfil privado leva a Editar perfil, (onde está o seletor de visibilidade)", async () => {
  await renderScreen(<PrivateProfileNotice />);
  await fireEvent.press(await screen.findByRole("button", { name: "Editar perfil" }));
  expect(mockRouter.push).toHaveBeenCalledWith("/voce/editar-perfil");
});
