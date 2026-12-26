import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";

import { ApiError, api } from "@/api/client";
import type { CommunityHit, CommunityOut, Me, PostIn, PostOut, SearchOut } from "@/api/types";
import DescobrirScreen from "@/app/(tabs)/comunidades/descobrir";
import NovoScreen from "@/app/(tabs)/rede/novo";
import BuscaScreen from "@/app/(tabs)/rede/busca";
import { communityHref } from "@/features/comunidades/routes";
import { PostCard } from "@/features/rede/PostCard";

import { renderScreen, router } from "./helpers/render";

jest.mock("expo-router", () => ({ useRouter: () => require("./helpers/render").router, useLocalSearchParams: () => ({}) }));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;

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
const minor = me({ birth_date: "2012-01-01", is_restricted_minor: true });
const noUsername = me({ username: null });

const community = (id: string, name: string, over: Partial<CommunityOut> = {}): CommunityOut => ({
  id,
  name,
  description: null,
  category: "enem",
  visibility: "public",
  join_policy: "open",
  image_file_id: null,
  member_count: 12,
  my_role: null,
  my_status: null,
  ...over,
});
const mineOf = (id: string, name: string, over: Partial<CommunityOut> = {}) =>
  community(id, name, { my_role: "member", my_status: "active", ...over });

const hit = (id: string, name: string): CommunityHit => ({ id, name, category: "vestibular", member_count: 7 });

const post = (over: Partial<PostOut> = {}): PostOut => ({
  id: "p1",
  author: { id: "u2", username: "bia", display_name: "Bia Lima", avatar_file_id: null },
  kind: "text",
  title: "Dúvida de probabilidade",
  body: "Alguém me explica?",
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

type Page = { items: CommunityOut[]; pending: CommunityOut[]; next_cursor: string | null };
type Server = {
  me?: Me;
  /** Resposta de `scope=mine`; um Error falha a consulta e uma promessa pendente a deixa carregando. */
  mine?: CommunityOut[] | Error | Promise<never>;
  /** Respostas de `scope=discover` por caminho completo. */
  discover?: Record<string, Page | Error>;
  /** Respostas de `/search`, por `type`. */
  search?: Record<string, SearchOut>;
  /** Resposta de `POST /posts`. */
  post?: () => unknown;
};

const emptySearch = (over: Partial<SearchOut> = {}): SearchOut => ({
  users: [],
  posts: [],
  subjects: [],
  topics: [],
  questions: [],
  ...over,
});
const page = (items: CommunityOut[], next_cursor: string | null = null): Page => ({ items, pending: [], next_cursor });

function serve(server: Server = {}) {
  apiMock.mockImplementation(async (path: string, init?: { method?: string }) => {
    const method = init?.method ?? "GET";
    if (path === "/me") return server.me ?? me();
    if (path === "/enrollments") return [];
    if (path === "/learn/subjects") return [];
    if (path === "/activity/streak")
      return { current: 5, longest: 9, active_days_total: 20, today: {}, goal_minutes: 30, min_seconds: 300, min_questions: 5 };
    if (path === "/learn/overview?period=week") return { studied_seconds_last_7d: 5400 };
    if (path === "/communities?scope=mine") {
      const mine = server.mine ?? [];
      if (mine instanceof Error) throw mine;
      if (mine instanceof Promise) return mine;
      return page(mine);
    }
    if (server.discover && path in server.discover) {
      const r = server.discover[path];
      if (r instanceof Error) throw r;
      return r;
    }
    if (path.startsWith("/search?") && server.search) {
      const type = new URL(`http://x${path}`).searchParams.get("type")!;
      if (type in server.search) return server.search[type];
    }
    if (path === "/posts" && method === "POST") {
      const result = server.post ? server.post() : post({ id: "p-novo" });
      if (result instanceof Error) throw result;
      return result;
    }
    throw new Error(`rota inesperada ${method} ${path}`);
  });
}

const discoverUrl = (q: string, cursor?: string) =>
  `/communities?scope=discover&q=${encodeURIComponent(q)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
const calls = (prefix: string) => apiMock.mock.calls.map(([p]) => String(p)).filter((p) => p.startsWith(prefix));
const sentPosts = () =>
  apiMock.mock.calls.filter(([p, i]) => p === "/posts" && i?.method === "POST").map(([, i]) => i.body as PostIn);

async function settle(ms = 400) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  apiMock.mockReset();
  router.push.mockReset();
  router.back.mockReset();
});
afterEach(() => jest.useRealTimers());

// --- Descobrir ----------------------------------------------------------------------------------

describe("Descobrir comunidades", () => {
  const input = () => screen.getByLabelText("Buscar comunidades");
  const type = async (text: string) => {
    await fireEvent.changeText(input(), text);
    await settle();
  };

  test("busca com debounce, lista os resultados e o toque abre a comunidade", async () => {
    serve({ discover: { [discoverUrl("enem")]: page([community("k1", "ENEM 2027")]) } });
    await renderScreen(<DescobrirScreen />);
    await screen.findByLabelText("Buscar comunidades");
    await fireEvent.changeText(input(), "enem");
    // Ainda dentro do debounce: nada foi pedido.
    expect(calls("/communities?scope=discover")).toEqual([]);
    await settle();
    await fireEvent.press(await screen.findByRole("button", { name: /Abrir comunidade ENEM 2027/ }));
    expect(router.push).toHaveBeenCalledWith(communityHref("k1"));
    expect(calls("/communities?scope=discover")).toEqual([discoverUrl("enem")]);
  });

  test("menos de 2 caracteres mostra a dica e não faz requisição", async () => {
    serve();
    await renderScreen(<DescobrirScreen />);
    await screen.findByLabelText("Buscar comunidades");
    expect(screen.getByText("Digite ao menos 2 letras para buscar comunidades")).toBeTruthy();
    await type("e");
    await type("  e ");
    await settle(2000);
    expect(calls("/communities?scope=discover")).toEqual([]);
    expect(screen.getByText("Digite ao menos 2 letras para buscar comunidades")).toBeTruthy();
  });

  test("o termo vai como texto puro (aparado e codificado)", async () => {
    serve({ discover: { [discoverUrl("100%_<b>")]: page([]) } });
    await renderScreen(<DescobrirScreen />);
    await screen.findByLabelText("Buscar comunidades");
    await type("  100%_<b> ");
    await waitFor(() => expect(calls("/communities?scope=discover")).toEqual([discoverUrl("100%_<b>")]));
  });

  test("sem resultados mostra o vazio honesto", async () => {
    serve({ discover: { [discoverUrl("xyz")]: page([]) } });
    await renderScreen(<DescobrirScreen />);
    await screen.findByLabelText("Buscar comunidades");
    await type("xyz");
    expect(await screen.findByText("Nenhuma comunidade encontrada")).toBeTruthy();
  });

  test("erro mostra 'Tentar de novo' e a nova tentativa funciona", async () => {
    // 4xx não é repetida sozinha pelo cliente: o erro aparece de imediato.
    serve({ discover: { [discoverUrl("enem")]: new ApiError(429, "limite") } });
    await renderScreen(<DescobrirScreen />);
    await screen.findByLabelText("Buscar comunidades");
    await type("enem");
    await screen.findByText("Tentar de novo");
    serve({ discover: { [discoverUrl("enem")]: page([community("k1", "ENEM 2027")]) } });
    await fireEvent.press(screen.getByLabelText("Tentar de novo"));
    expect(await screen.findByRole("button", { name: /Abrir comunidade ENEM 2027/ })).toBeTruthy();
  });

  test("carrega mais por cursor, sem duplicar", async () => {
    serve({
      discover: {
        [discoverUrl("enem")]: page([community("k1", "ENEM 2027"), community("k2", "ENEM Redação")], "c2"),
        [discoverUrl("enem", "c2")]: page([community("k2", "ENEM Redação"), community("k3", "ENEM Física")]),
      },
    });
    await renderScreen(<DescobrirScreen />);
    await screen.findByLabelText("Buscar comunidades");
    await type("enem");
    await fireEvent.press(await screen.findByLabelText("Carregar mais"));
    await screen.findByRole("button", { name: /Abrir comunidade ENEM Física/ });
    expect(screen.getAllByRole("button", { name: /Abrir comunidade ENEM Redação/ })).toHaveLength(1);
    expect(screen.queryByLabelText("Carregar mais")).toBeNull();
  });

  test("o nome da comunidade é texto puro", async () => {
    const evil = "<b>oi</b> [x](http://e.com)";
    serve({ discover: { [discoverUrl("oi")]: page([community("k1", evil)]) } });
    await renderScreen(<DescobrirScreen />);
    await screen.findByLabelText("Buscar comunidades");
    await type("oi");
    expect(await screen.findByText(evil)).toBeTruthy();
  });

  test.each([
    ["menor restrito", minor],
    ["adulto sem username", noUsername],
  ])("%s vê o aviso no lugar da busca e nenhuma requisição de descoberta é feita", async (_name, who) => {
    serve({ me: who });
    await renderScreen(<DescobrirScreen />);
    expect(await screen.findByText(/Descobrir comunidades públicas exige/)).toBeTruthy();
    expect(screen.queryByLabelText("Buscar comunidades")).toBeNull();
    await settle(2000);
    expect(calls("/communities")).toEqual([]);
  });

  test("desmontar durante o debounce não pede nem atualiza nada", async () => {
    serve();
    const { unmount } = await renderScreen(<DescobrirScreen />);
    await screen.findByLabelText("Buscar comunidades");
    await fireEvent.changeText(input(), "enem");
    await unmount();
    await settle(2000);
    expect(calls("/communities?scope=discover")).toEqual([]);
  });
});

// --- Composer -----------------------------------------------------------------------------------

describe("Composer: Publicar em uma comunidade", () => {
  async function open(server: Server = {}) {
    serve(server);
    const view = await renderScreen(<NovoScreen />);
    await screen.findByLabelText("Publicar");
    return view;
  }
  const write = async (text = "Olá") => fireEvent.changeText(screen.getByLabelText("Texto da publicação"), text);
  const publish = async () => fireEvent.press(screen.getByLabelText("Publicar"));

  test("lista só comunidades públicas em que sou membro ativo e envia community_id", async () => {
    await open({
      mine: [
        mineOf("k1", "ENEM 2027"),
        mineOf("k2", "Grupo da turma", { visibility: "private", join_policy: "invite" }),
        mineOf("k3", "Vestibular SP", { my_role: "admin" }),
        community("k4", "Em análise", { my_status: "pending" }),
      ],
    });
    await screen.findByText("Publicar em uma comunidade");
    expect(screen.getByLabelText("Comunidade ENEM 2027")).toBeTruthy();
    expect(screen.getByLabelText("Comunidade Vestibular SP")).toBeTruthy();
    expect(screen.queryByLabelText("Comunidade Grupo da turma")).toBeNull();
    expect(screen.queryByLabelText("Comunidade Em análise")).toBeNull();
    await write();
    await fireEvent.press(screen.getByLabelText("Comunidade ENEM 2027"));
    await publish();
    await waitFor(() => expect(sentPosts()).toHaveLength(1));
    expect(sentPosts()[0].community_id).toBe("k1");
  });

  test("'Nenhuma' é o padrão: sem escolha, o corpo não leva community_id", async () => {
    await open({ mine: [mineOf("k1", "ENEM 2027")] });
    await screen.findByText("Publicar em uma comunidade");
    expect(screen.getByLabelText("Nenhuma comunidade").props.accessibilityState?.selected).toBe(true);
    await write();
    await publish();
    await waitFor(() => expect(sentPosts()).toHaveLength(1));
    expect("community_id" in sentPosts()[0]).toBe(false);
  });

  test("voltar para 'Nenhuma' tira o community_id", async () => {
    await open({ mine: [mineOf("k1", "ENEM 2027")] });
    await screen.findByText("Publicar em uma comunidade");
    await fireEvent.press(screen.getByLabelText("Comunidade ENEM 2027"));
    await fireEvent.press(screen.getByLabelText("Nenhuma comunidade"));
    await write();
    await publish();
    await waitFor(() => expect(sentPosts()).toHaveLength(1));
    expect("community_id" in sentPosts()[0]).toBe(false);
  });

  test("sem comunidades públicas em que seja membro, o seletor não aparece e publicar funciona", async () => {
    await open({ mine: [mineOf("k2", "Grupo", { visibility: "private", join_policy: "invite" })] });
    await write();
    await waitFor(() => expect(calls("/communities?scope=mine").length).toBeGreaterThan(0));
    expect(screen.queryByText("Publicar em uma comunidade")).toBeNull();
    await publish();
    await waitFor(() => expect(sentPosts()).toHaveLength(1));
  });

  test("enquanto carrega, o seletor some e nunca bloqueia a publicação", async () => {
    await open({ mine: new Promise<never>(() => {}) });
    expect(screen.queryByText("Publicar em uma comunidade")).toBeNull();
    await write();
    expect(screen.getByLabelText("Publicar").props.accessibilityState?.disabled).toBeFalsy();
  });

  test("falha ao listar as comunidades não impede publicar", async () => {
    await open({ mine: new ApiError(500, "boom") });
    await write();
    await publish();
    await waitFor(() => expect(sentPosts()).toHaveLength(1));
    expect(screen.queryByText("Publicar em uma comunidade")).toBeNull();
  });

  test("menor restrito não vê o formulário nem pede as comunidades", async () => {
    serve({ me: minor, mine: [mineOf("k1", "ENEM 2027")] });
    await renderScreen(<NovoScreen />);
    await screen.findByText(/é preciso ter 18 anos ou mais/);
    expect(screen.queryByText("Publicar em uma comunidade")).toBeNull();
    expect(calls("/communities")).toEqual([]);
  });

  test("404 por community_id mostra o texto honesto e não publica sem a comunidade", async () => {
    await open({ mine: [mineOf("k1", "ENEM 2027")], post: () => new ApiError(404, "comunidade nao encontrada") });
    await screen.findByText("Publicar em uma comunidade");
    await write();
    await fireEvent.press(screen.getByLabelText("Comunidade ENEM 2027"));
    await publish();
    expect(await screen.findByText(/a comunidade não está mais disponível/i)).toBeTruthy();
    expect(sentPosts()).toHaveLength(1);
    expect(router.back).not.toHaveBeenCalled();
    // Uma nova tentativa ainda leva a comunidade escolhida: nunca publica sem ela por conta própria.
    await publish();
    await waitFor(() => expect(sentPosts()).toHaveLength(2));
    expect(sentPosts()[1].community_id).toBe("k1");
  });

  test("403 por community_id mostra o texto do servidor", async () => {
    await open({
      mine: [mineOf("k1", "ENEM 2027")],
      post: () => new ApiError(403, "voce nao pode publicar nesta comunidade"),
    });
    await screen.findByText("Publicar em uma comunidade");
    await write();
    await fireEvent.press(screen.getByLabelText("Comunidade ENEM 2027"));
    await publish();
    expect(await screen.findByText("voce nao pode publicar nesta comunidade")).toBeTruthy();
  });

  test("a comunidade escolhida que deixa de estar na lista bloqueia a publicação com aviso", async () => {
    const { client } = await open({ mine: [mineOf("k1", "ENEM 2027")] });
    await screen.findByText("Publicar em uma comunidade");
    await write();
    await fireEvent.press(screen.getByLabelText("Comunidade ENEM 2027"));
    serve({ mine: [mineOf("k9", "Outra")] });
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["communities"] });
    });
    expect(await screen.findByText(/A comunidade escolhida não está mais disponível/)).toBeTruthy();
    expect(screen.getByLabelText("Publicar").props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(screen.getByLabelText("Nenhuma comunidade"));
    await waitFor(() => expect(screen.getByLabelText("Publicar").props.accessibilityState?.disabled).toBeFalsy());
  });
});

// --- PostCard -----------------------------------------------------------------------------------

describe("PostCard: selo da comunidade", () => {
  test("com community mostra o selo e o toque abre a comunidade", async () => {
    serve();
    await renderScreen(<PostCard post={post({ community: { id: "k1", name: "ENEM 2027" } })} />);
    const badge = await screen.findByRole("button", { name: "Abrir comunidade ENEM 2027" });
    await fireEvent.press(badge);
    expect(router.push).toHaveBeenCalledWith(communityHref("k1"), { withAnchor: true });
    expect(screen.getByText("ENEM 2027")).toBeTruthy();
  });

  test("sem community (a API omite a chave) não há selo nem erro", async () => {
    serve();
    const p = post();
    expect("community" in p).toBe(false);
    await renderScreen(<PostCard post={p} />);
    expect(screen.queryByText(/Comunidade/)).toBeNull();
    expect(screen.getByText("Dúvida de probabilidade")).toBeTruthy();
    // Nem pede o perfil só para o selo.
    expect(calls("/me")).toEqual([]);
  });

  test.each([
    ["menor restrito", minor],
    ["adulto sem username", noUsername],
  ])("%s vê o nome como texto, sem toque", async (_name, who) => {
    serve({ me: who });
    await renderScreen(<PostCard post={post({ community: { id: "k1", name: "ENEM 2027" } })} />);
    await waitFor(() => expect(calls("/me")).toHaveLength(1));
    expect(await screen.findByText("ENEM 2027")).toBeTruthy();
    await settle(100);
    expect(screen.queryByRole("button", { name: /Abrir comunidade/ })).toBeNull();
  });

  test("o nome da comunidade é texto puro", async () => {
    serve();
    const evil = "<script>x</script> **a**";
    await renderScreen(<PostCard post={post({ community: { id: "k1", name: evil } })} />);
    expect(await screen.findByText(evil)).toBeTruthy();
  });
});

// --- Busca --------------------------------------------------------------------------------------

describe("Busca: filtro Comunidades", () => {
  const typeSearch = async (text: string) => {
    await fireEvent.changeText(screen.getByLabelText("Buscar na Rede"), text);
    await settle();
  };

  test("o filtro pede type=communities e o toque abre a comunidade", async () => {
    serve({ search: { communities: emptySearch({ communities: [hit("k1", "ENEM 2027"), hit("k2", "Vestibular SP")] }) } });
    await renderScreen(<BuscaScreen />);
    await fireEvent.press(screen.getByRole("tab", { name: "Comunidades" }));
    await typeSearch("enem");
    await fireEvent.press(await screen.findByRole("button", { name: /Abrir comunidade ENEM 2027/ }));
    expect(router.push).toHaveBeenCalledWith(communityHref("k1"), { withAnchor: true });
    expect(screen.getByText("Vestibular SP")).toBeTruthy();
    expect(calls("/search")).toEqual(["/search?q=enem&type=communities"]);
  });

  test("os filtros anteriores continuam e 'Tudo' não mostra comunidades", async () => {
    serve({ search: { all: emptySearch({ communities: [hit("k1", "Vaza")] }) } });
    await renderScreen(<BuscaScreen />);
    for (const name of ["Tudo", "Pessoas", "Publicações", "Matérias", "Questões", "Comunidades"]) {
      expect(screen.getByRole("tab", { name })).toBeTruthy();
    }
    await typeSearch("enem");
    await screen.findByText(/Nada encontrado/);
    expect(screen.queryByText("Vaza")).toBeNull();
  });

  test("sem resultado mostra o vazio honesto", async () => {
    serve({ search: { communities: emptySearch({ communities: [] }) } });
    await renderScreen(<BuscaScreen />);
    await fireEvent.press(screen.getByRole("tab", { name: "Comunidades" }));
    await typeSearch("zzz");
    expect(await screen.findByText("Nada encontrado para “zzz”")).toBeTruthy();
  });

  test.each([
    ["menor restrito", minor],
    ["adulto sem username", noUsername],
  ])("%s: lista vazia explica o que a descoberta exige, sem dizer que não existe", async (_name, who) => {
    serve({ me: who, search: { communities: emptySearch({ communities: [] }) } });
    await renderScreen(<BuscaScreen />);
    await fireEvent.press(screen.getByRole("tab", { name: "Comunidades" }));
    await typeSearch("enem");
    expect(await screen.findByText(/Descobrir comunidades públicas exige/)).toBeTruthy();
    expect(screen.queryByText(/Nada encontrado/)).toBeNull();
  });

  test("o nome da comunidade é texto puro", async () => {
    const evil = "<b>oi</b>";
    serve({ search: { communities: emptySearch({ communities: [hit("k1", evil)] }) } });
    await renderScreen(<BuscaScreen />);
    await fireEvent.press(screen.getByRole("tab", { name: "Comunidades" }));
    await typeSearch("oi");
    expect(await screen.findByText(evil)).toBeTruthy();
  });
});
