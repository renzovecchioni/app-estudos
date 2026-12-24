import { QueryClient, QueryClientProvider, type InfiniteData } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import type { ReactNode } from "react";

import { ApiError, api } from "@/api/client";
import {
  socialErrorMessage,
  socialKeys,
  useAnswerPost,
  useBlock,
  useCreateComment,
  useCreatePost,
  useFeed,
  useFileUrl,
  useFollow,
  usePost,
  useReport,
  useSaveToSubject,
  useSavedPosts,
  useSearch,
  useToggleSaved,
  useToggleSupport,
} from "@/api/social";
import type { FeedPage, PostOut } from "@/api/types";

jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;

// Consultas com `gcTime` próprio (ex.: URL de arquivo) deixam um timer vivo que impede o Jest de sair.
const clients: QueryClient[] = [];
afterEach(() => clients.splice(0).forEach((c) => c.clear()));

function makeClient() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } },
  });
  clients.push(client);
  return client;
}
async function setup<T>(hook: () => T, client = makeClient()) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, ...(await renderHook(hook, { wrapper })) };
}

const post = (over: Partial<PostOut> = {}): PostOut => ({
  id: "p1",
  author: { id: "u1", username: "ana", display_name: "Ana", avatar_file_id: null },
  kind: "text",
  title: null,
  body: "Oi",
  visibility: "public",
  audience: "public",
  subject: null,
  topic: null,
  attachments: [],
  question: null,
  achievement: null,
  support_count: 2,
  comment_count: 1,
  answer_count: 0,
  supported_by_me: false,
  saved_by_me: false,
  status: "visible",
  created_at: "2026-12-23T10:00:00Z",
  ...over,
});

const urls = () => apiMock.mock.calls.map(([p]) => String(p));

beforeEach(() => {
  apiMock.mockReset();
  process.env.EXPO_PUBLIC_API_URL = "http://api.test";
});

// --- feed --------------------------------------------------------------------------------

test("useFeed 'following' pagina por cursor e para quando next_cursor é nulo", async () => {
  apiMock
    .mockResolvedValueOnce({ items: [post()], next_cursor: "c 1+/=", next_page: null })
    .mockResolvedValueOnce({ items: [post({ id: "p2" })], next_cursor: null, next_page: null });
  const { result } = await setup(() => useFeed("following"));
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(urls()[0]).toBe("/feed?tab=following");
  expect(result.current.hasNextPage).toBe(true);

  await act(async () => {
    await result.current.fetchNextPage();
  });
  expect(urls()[1]).toBe(`/feed?tab=following&cursor=${encodeURIComponent("c 1+/=")}`);
  await waitFor(() => expect(result.current.hasNextPage).toBe(false));
  expect(result.current.data?.pages.flatMap((p) => p.items).map((p) => p.id)).toEqual(["p1", "p2"]);
});

test("useFeed 'for_you' pagina por page e para quando next_page é nulo", async () => {
  apiMock
    .mockResolvedValueOnce({ items: [post()], next_cursor: null, next_page: 1 })
    .mockResolvedValueOnce({ items: [post({ id: "p2" })], next_cursor: null, next_page: null });
  const { result } = await setup(() => useFeed("for_you"));
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(urls()[0]).toBe("/feed?tab=for_you&page=0");
  expect(result.current.hasNextPage).toBe(true);

  await act(async () => {
    await result.current.fetchNextPage();
  });
  expect(urls()[1]).toBe("/feed?tab=for_you&page=1");
  await waitFor(() => expect(result.current.hasNextPage).toBe(false));
});

test("as duas abas do feed têm chaves separadas", () => {
  expect(socialKeys.feed("for_you")).not.toEqual(socialKeys.feed("following"));
});

// --- arquivo -----------------------------------------------------------------------------

test("useFileUrl junta o caminho relativo com a API e guarda por 4 minutos", async () => {
  apiMock.mockResolvedValue({ path: "/files/f1/content?token=abc", expires_in: 300 });
  const { result, client } = await setup(() => useFileUrl("f1"));
  await waitFor(() => expect(result.current.data).toBe("http://api.test/files/f1/content?token=abc"));
  expect(urls()).toEqual(["/files/f1/link"]);

  const observer = client.getQueryCache().find({ queryKey: socialKeys.fileUrl("f1") })!.observers[0];
  expect(observer.options.staleTime).toBe(4 * 60 * 1000);

  // Outra tela pedindo a mesma foto logo depois reaproveita a URL: não há nova chamada.
  const again = await setup(() => useFileUrl("f1"), client);
  await waitFor(() => expect(again.result.current.data).toBeTruthy());
  expect(urls()).toEqual(["/files/f1/link"]);
});

test("useFileUrl aceita URL já absoluta e não pede nada sem id", async () => {
  apiMock.mockResolvedValue({ path: "https://cdn.test/f1?sig=1", expires_in: 300 });
  const { result } = await setup(() => useFileUrl("f1"));
  await waitFor(() => expect(result.current.data).toBe("https://cdn.test/f1?sig=1"));

  apiMock.mockClear();
  await setup(() => useFileUrl(null));
  expect(apiMock).not.toHaveBeenCalled();
});

// --- apoio e salvar otimistas --------------------------------------------------------------

function seed(client: QueryClient, p = post()) {
  client.setQueryData(socialKeys.post(p.id), p);
  client.setQueryData<InfiniteData<FeedPage>>(socialKeys.feed("following"), {
    pages: [{ items: [p, post({ id: "other" })], next_cursor: null, next_page: null }],
    pageParams: [null],
  });
}
const feedPost = (client: QueryClient, id = "p1") =>
  client
    .getQueryData<InfiniteData<FeedPage>>(socialKeys.feed("following"))!
    .pages[0].items.find((p) => p.id === id)!;

test("apoiar atualiza o post e o feed na hora, antes de a API responder", async () => {
  let finish!: () => void;
  apiMock.mockReturnValue(new Promise<void>((r) => (finish = r)));
  const { result, client } = await setup(() => useToggleSupport());
  seed(client);

  await act(async () => result.current.mutate({ postId: "p1", supported: true }));
  await waitFor(() => expect(client.getQueryData<PostOut>(socialKeys.post("p1"))!.supported_by_me).toBe(true));
  expect(client.getQueryData<PostOut>(socialKeys.post("p1"))!.support_count).toBe(3);
  expect(feedPost(client).supported_by_me).toBe(true);
  expect(feedPost(client, "other").supported_by_me).toBe(false);
  expect(apiMock).toHaveBeenCalledWith("/posts/p1/support", { method: "PUT" });

  await act(async () => finish());
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(client.getQueryData<PostOut>(socialKeys.post("p1"))!.support_count).toBe(3);
});

test("o apoio reverte quando a API falha", async () => {
  apiMock.mockRejectedValue(new ApiError(500, "Erro 500"));
  const { result, client } = await setup(() => useToggleSupport());
  seed(client);

  await act(async () => {
    await result.current.mutateAsync({ postId: "p1", supported: true }).catch(() => {});
  });
  const restored = client.getQueryData<PostOut>(socialKeys.post("p1"))!;
  expect(restored.supported_by_me).toBe(false);
  expect(restored.support_count).toBe(2);
  expect(feedPost(client).supported_by_me).toBe(false);
  expect(feedPost(client).support_count).toBe(2);
});

test("tirar o apoio usa DELETE e diminui a contagem", async () => {
  apiMock.mockResolvedValue(undefined);
  const { result, client } = await setup(() => useToggleSupport());
  seed(client, post({ supported_by_me: true, support_count: 4 }));
  await act(async () => {
    await result.current.mutateAsync({ postId: "p1", supported: false });
  });
  expect(apiMock).toHaveBeenCalledWith("/posts/p1/support", { method: "DELETE" });
  expect(feedPost(client).support_count).toBe(3);
  expect(feedPost(client).supported_by_me).toBe(false);
});

test("salvar é otimista, reverte em erro e atualiza a lista Salvos ao terminar", async () => {
  apiMock.mockRejectedValueOnce(new ApiError(429, "Muitas tentativas. Aguarde e tente de novo."));
  const { result, client } = await setup(() => useToggleSaved());
  seed(client);
  await act(async () => {
    await result.current.mutateAsync({ postId: "p1", saved: true }).catch(() => {});
  });
  expect(feedPost(client).saved_by_me).toBe(false);

  apiMock.mockResolvedValueOnce(undefined);
  client.setQueryData(socialKeys.saved, { pages: [], pageParams: [] });
  await act(async () => {
    await result.current.mutateAsync({ postId: "p1", saved: true });
  });
  expect(apiMock).toHaveBeenLastCalledWith("/posts/p1/saved", { method: "PUT" });
  expect(feedPost(client).saved_by_me).toBe(true);
  expect(client.getQueryState(socialKeys.saved)!.isInvalidated).toBe(true);
});

// --- apoio/salvar: reconciliação com o servidor ----------------------------------------------

/** Feed "Seguindo" ativo + o hook de apoio/salvar no mesmo componente. */
function withFeed<T>(useToggle: () => T) {
  return () => {
    const feed = useFeed("following");
    // O TanStack só avisa de mudanças em campos lidos durante a renderização.
    void [feed.isFetchingNextPage, feed.data, feed.isSuccess];
    return { feed, toggle: useToggle() };
  };
}
const deferred = () => {
  let resolve!: (v?: unknown) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

test("duas chamadas sobrepostas que falham terminam iguais ao servidor", async () => {
  const server = post(); // o servidor nunca mudou: não apoiado, contador 2
  const on = deferred();
  const off = deferred();
  apiMock.mockImplementation((path: string, init?: { method?: string }) => {
    if (path.startsWith("/feed")) return Promise.resolve({ items: [server], next_cursor: null, next_page: null });
    return init?.method === "PUT" ? on.promise : off.promise;
  });
  const { result, client } = await setup(withFeed(useToggleSupport));
  await waitFor(() => expect(result.current.feed.isSuccess).toBe(true));

  let m1!: Promise<unknown>;
  let m2!: Promise<unknown>;
  await act(async () => {
    m1 = result.current.toggle.mutateAsync({ postId: "p1", supported: true }).catch(() => {});
  });
  await act(async () => {
    m2 = result.current.toggle.mutateAsync({ postId: "p1", supported: false }).catch(() => {});
  });
  await act(async () => {
    on.reject(new ApiError(0, "Sem conexão com o servidor", true));
    await m1;
  });
  await act(async () => {
    off.reject(new ApiError(0, "Sem conexão com o servidor", true));
    await m2;
  });
  await waitFor(() => expect(feedPost(client).supported_by_me).toBe(false));
  expect(feedPost(client).support_count).toBe(2);
});

test("ao terminar a última mutação do post, revalida feeds, perfil e salvos; antes disso, não", async () => {
  const first = deferred();
  const second = deferred();
  const results = [first.promise, second.promise];
  let feedCalls = 0;
  apiMock.mockImplementation((path: string) => {
    if (path.startsWith("/feed")) {
      feedCalls += 1;
      return Promise.resolve({ items: [post()], next_cursor: null, next_page: null });
    }
    return results.shift();
  });
  const { result, client } = await setup(withFeed(useToggleSupport));
  await waitFor(() => expect(result.current.feed.isSuccess).toBe(true));
  client.setQueryData(socialKeys.profilePosts("ana"), { pages: [], pageParams: [] });
  client.setQueryData(socialKeys.saved, { pages: [], pageParams: [] });
  client.setQueryData(socialKeys.profile("ana"), { id: "u1" });
  client.setQueryData(socialKeys.comments("p1"), { pages: [], pageParams: [] });
  const stale = (key: readonly unknown[]) => client.getQueryState(key)!.isInvalidated;
  expect(feedCalls).toBe(1);

  let m1!: Promise<unknown>;
  let m2!: Promise<unknown>;
  await act(async () => {
    m1 = result.current.toggle.mutateAsync({ postId: "p1", supported: true });
  });
  await act(async () => {
    m2 = result.current.toggle.mutateAsync({ postId: "p1", supported: false });
  });
  await act(async () => {
    first.resolve();
    await m1;
  });
  // Ainda há outra do mesmo post em andamento: nada é relido.
  expect(feedCalls).toBe(1);
  expect(stale(socialKeys.profilePosts("ana"))).toBe(false);
  expect(stale(socialKeys.saved)).toBe(false);

  await act(async () => {
    second.resolve();
    await m2;
  });
  await waitFor(() => expect(feedCalls).toBe(2));
  expect(stale(socialKeys.profilePosts("ana"))).toBe(true);
  expect(stale(socialKeys.saved)).toBe(true);
  expect(stale(socialKeys.profile("ana"))).toBe(false);
  expect(stale(socialKeys.comments("p1"))).toBe(false);
});

test("salvar também reconcilia só quando a última mutação do post termina", async () => {
  const on = deferred();
  const off = deferred();
  const results = [on.promise, off.promise];
  let feedCalls = 0;
  apiMock.mockImplementation((path: string) => {
    if (path.startsWith("/feed")) {
      feedCalls += 1;
      return Promise.resolve({ items: [post()], next_cursor: null, next_page: null });
    }
    return results.shift();
  });
  const { result } = await setup(withFeed(useToggleSaved));
  await waitFor(() => expect(result.current.feed.isSuccess).toBe(true));
  let m1!: Promise<unknown>;
  let m2!: Promise<unknown>;
  await act(async () => {
    m1 = result.current.toggle.mutateAsync({ postId: "p1", saved: true }).catch(() => {});
  });
  await act(async () => {
    m2 = result.current.toggle.mutateAsync({ postId: "p1", saved: false }).catch(() => {});
  });
  await act(async () => {
    on.reject(new ApiError(0, "Sem conexão com o servidor", true));
    await m1;
  });
  expect(feedCalls).toBe(1);
  await act(async () => {
    off.reject(new ApiError(0, "Sem conexão com o servidor", true));
    await m2;
  });
  await waitFor(() => expect(feedCalls).toBe(2));
});

test("a releitura em andamento do toque 1 não sobrescreve o toque 2", async () => {
  // Servidor de verdade: o estado muda no PUT/DELETE e cada leitura devolve o estado do momento
  // em que FOI ENVIADA (a releitura lenta é enviada antes do toque 2).
  const server = { supported: false };
  const view = () => post({ supported_by_me: server.supported, support_count: server.supported ? 3 : 2 });
  const slow = deferred();
  let feedCalls = 0;
  apiMock.mockImplementation((path: string, init?: { method?: string }) => {
    if (init?.method === "PUT") {
      server.supported = true;
      return Promise.resolve();
    }
    if (init?.method === "DELETE") {
      server.supported = false;
      return Promise.resolve();
    }
    if (path.startsWith("/feed")) {
      feedCalls += 1;
      const sent = view();
      const page = { items: [sent], next_cursor: null, next_page: null };
      return feedCalls === 2 ? slow.promise.then(() => page) : Promise.resolve(page);
    }
    if (path === "/saved-posts") return Promise.resolve({ items: [view()], next_cursor: null });
    return Promise.resolve(view()); // GET /posts/p1
  });
  const { result, client } = await setup(() => {
    const feed = useFeed("following");
    const detail = usePost("p1");
    const saved = useSavedPosts();
    void [feed.data, detail.data, saved.data];
    return { toggle: useToggleSupport() };
  });
  await waitFor(() => expect(feedPost(client).id).toBe("p1"));
  await waitFor(() => expect(client.getQueryData(socialKeys.saved)).toBeDefined());
  await waitFor(() => expect(client.getQueryData(socialKeys.post("p1"))).toBeDefined());

  await act(async () => {
    await result.current.toggle.mutateAsync({ postId: "p1", supported: true });
  });
  await waitFor(() => expect(feedCalls).toBe(2)); // releitura lenta em andamento
  await act(async () => {
    await result.current.toggle.mutateAsync({ postId: "p1", supported: false });
  });
  await act(async () => {
    slow.resolve(); // a resposta velha (apoiado) chega depois do toque 2
  });

  const savedItems = () => client.getQueryData<InfiniteData<FeedPage>>(socialKeys.saved)!.pages[0].items;
  await waitFor(() => {
    expect(feedPost(client).supported_by_me).toBe(false);
    expect(feedPost(client).support_count).toBe(2);
    expect(client.getQueryData<PostOut>(socialKeys.post("p1"))!.supported_by_me).toBe(false);
    expect(savedItems()[0].supported_by_me).toBe(false);
  });
});

/** Servidor falso com estado real; a 1ª leitura da página 2 fica presa até `release()`. */
function pagingServer(state: { supported: boolean; saved: boolean }) {
  const page2 = deferred();
  let page2Calls = 0;
  const view = (id = "p1") =>
    post({
      id,
      supported_by_me: id === "p1" && state.supported,
      support_count: id === "p1" && state.supported ? 3 : 2,
      saved_by_me: id === "p1" && state.saved,
    });
  apiMock.mockImplementation((path: string, init?: { method?: string }) => {
    if (init?.method === "PUT" || init?.method === "DELETE") {
      const on = init.method === "PUT";
      if (path.endsWith("/support")) state.supported = on;
      else state.saved = on;
      return Promise.resolve();
    }
    if (path === "/feed?tab=following")
      return Promise.resolve({ items: [view()], next_cursor: "c1", next_page: null });
    if (path.startsWith("/feed?tab=following&cursor=")) {
      page2Calls += 1;
      const page = { items: [view("p2")], next_cursor: null, next_page: null };
      return page2Calls === 1 ? page2.promise.then(() => page) : Promise.resolve(page);
    }
    return Promise.resolve(view());
  });
  return { release: () => page2.resolve() };
}

test("toque em post já carregado durante a paginação: ao terminar, o cartão é o do servidor", async () => {
  const state = { supported: false, saved: false };
  const server = pagingServer(state);
  const { result, client } = await setup(withFeed(useToggleSupport));
  await waitFor(() => expect(result.current.feed.isSuccess).toBe(true));
  await act(async () => {
    void result.current.feed.fetchNextPage();
  });
  await waitFor(() => expect(result.current.feed.isFetchingNextPage).toBe(true));

  await act(async () => {
    await result.current.toggle.mutateAsync({ postId: "p1", supported: true });
  });
  await act(async () => server.release());

  await waitFor(() => expect(result.current.feed.data?.pages).toHaveLength(2));
  await waitFor(() => {
    expect(feedPost(client).supported_by_me).toBe(true);
    expect(feedPost(client).support_count).toBe(3);
  });
  expect(result.current.feed.data?.pages).toHaveLength(2);
});

test("o mesmo vale para salvar durante a paginação", async () => {
  const state = { supported: false, saved: false };
  const server = pagingServer(state);
  const { result, client } = await setup(withFeed(useToggleSaved));
  await waitFor(() => expect(result.current.feed.isSuccess).toBe(true));
  await act(async () => {
    void result.current.feed.fetchNextPage();
  });
  await waitFor(() => expect(result.current.feed.isFetchingNextPage).toBe(true));

  await act(async () => {
    await result.current.toggle.mutateAsync({ postId: "p1", saved: true });
  });
  await act(async () => server.release());

  await waitFor(() => expect(result.current.feed.data?.pages).toHaveLength(2));
  await waitFor(() => expect(feedPost(client).saved_by_me).toBe(true));
});

test("um toque durante a PRIMEIRA busca de um termo não a cancela", async () => {
  const first = deferred();
  const result0 = { users: [], posts: [], subjects: [], topics: [], questions: [] };
  apiMock.mockImplementation((path: string) =>
    path.startsWith("/search") ? first.promise : Promise.resolve(undefined),
  );
  const { result } = await setup(() => ({ search: useSearch("ab", "all"), toggle: useToggleSupport() }));
  await waitFor(() => expect(apiMock).toHaveBeenCalledWith(expect.stringContaining("/search"), expect.anything()));
  await act(async () => {
    await result.current.toggle.mutateAsync({ postId: "p1", supported: true });
  });
  await act(async () => first.resolve(result0));
  await waitFor(() => expect(result.current.search.data).toEqual(result0));
});

/**
 * Feed "Seguindo" com 2 páginas, já paginado até o fim e ocioso. O TanStack não limpa
 * `fetchMeta.fetchMore` quando a paginação termina: o toque não pode confundir isso com
 * "paginando agora". `others` = apoios de outras pessoas (o servidor diverge do patch otimista).
 */
async function pagedIdleFeed<T>(useToggle: () => T) {
  const state = { supported: false, saved: false, others: 0 };
  const calls = { feed: 0 };
  let hold: ReturnType<typeof deferred> | null = null;
  const view = (id = "p1") =>
    post({
      id,
      supported_by_me: id === "p1" && state.supported,
      support_count: id === "p1" ? 2 + state.others + (state.supported ? 1 : 0) : 2,
      saved_by_me: id === "p1" && state.saved,
    });
  apiMock.mockImplementation((path: string, init?: { method?: string }) => {
    if (init?.method === "PUT" || init?.method === "DELETE") {
      const on = init.method === "PUT";
      if (path.endsWith("/support")) state.supported = on;
      else state.saved = on;
      return Promise.resolve();
    }
    if (path.startsWith("/feed?tab=following")) {
      calls.feed += 1;
      const page = path.includes("cursor=")
        ? { items: [view("p2")], next_cursor: null, next_page: null }
        : { items: [view()], next_cursor: "c1", next_page: null };
      // Uma leitura "presa" devolve o estado do momento em que foi ENVIADA.
      const gate = hold;
      return gate ? gate.promise.then(() => page) : Promise.resolve(page);
    }
    return Promise.resolve(view());
  });
  const rendered = await setup(withFeed(useToggle));
  const { result, client } = rendered;
  await waitFor(() => expect(result.current.feed.isSuccess).toBe(true));
  await act(async () => {
    await result.current.feed.fetchNextPage();
  });
  await waitFor(() => expect(result.current.feed.data?.pages).toHaveLength(2));
  const query = () => client.getQueryCache().find({ queryKey: socialKeys.feed("following") })!;
  await waitFor(() => {
    expect(query().state.fetchStatus).toBe("idle");
    expect(query().promise).toBeUndefined();
  });
  return {
    ...rendered,
    state,
    calls,
    query,
    holdReads: () => (hold = deferred()),
    freeReads: () => {
      const gate = hold;
      hold = null;
      gate?.resolve();
    },
  };
}

test("apoiar em feed já paginado e ocioso relê o servidor e termina igual a ele", async () => {
  const { result, client, state, calls } = await pagedIdleFeed(useToggleSupport);
  const before = calls.feed;
  state.others = 5; // alguém apoiou nesse meio-tempo: o servidor terá 8, o patch daria 3

  await act(async () => {
    await result.current.toggle.mutateAsync({ postId: "p1", supported: true });
  });
  await waitFor(() => expect(calls.feed).toBeGreaterThan(before));
  await waitFor(() => {
    expect(feedPost(client).supported_by_me).toBe(true);
    expect(feedPost(client).support_count).toBe(8);
  });
  expect(result.current.feed.data?.pages).toHaveLength(2);
});

test("salvar em feed já paginado e ocioso relê o servidor e termina igual a ele", async () => {
  const { result, client, state, calls } = await pagedIdleFeed(useToggleSaved);
  const before = calls.feed;
  state.others = 5;

  await act(async () => {
    await result.current.toggle.mutateAsync({ postId: "p1", saved: true });
  });
  await waitFor(() => expect(calls.feed).toBeGreaterThan(before));
  await waitFor(() => {
    expect(feedPost(client).saved_by_me).toBe(true);
    expect(feedPost(client).support_count).toBe(7);
  });
  expect(result.current.feed.data?.pages).toHaveLength(2);
});

test.each([
  ["apoiar", useToggleSupport, { postId: "p1", supported: true }],
  ["salvar", useToggleSaved, { postId: "p1", saved: true }],
] as const)(
  "%s cancela a releitura normal em voo de um feed já paginado",
  async (_name, useToggle, vars) => {
    const env = await pagedIdleFeed(useToggle as () => ReturnType<typeof useToggleSupport>);
    const { result, client, query } = env;
    env.holdReads();
    let refetch!: Promise<unknown>;
    await act(async () => {
      refetch = client.refetchQueries({ queryKey: socialKeys.feed("following") });
    });
    await waitFor(() => expect(query().state.fetchStatus).toBe("fetching"));
    const spy = jest.spyOn(query(), "cancel");
    // O PUT/DELETE fica preso: o que cancelar a releitura aqui é o `onMutate`, não o `onSettled`.
    const write = deferred();
    const serverImpl = apiMock.getMockImplementation()!;
    apiMock.mockImplementation((path: string, init?: { method?: string }) =>
      init?.method ? write.promise.then(() => serverImpl(path, init)) : serverImpl(path, init),
    );

    let mutation!: Promise<unknown>;
    await act(async () => {
      mutation = result.current.toggle.mutateAsync(vars as never);
    });
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ method: "PUT" })));
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    await act(async () => {
      write.resolve();
      await mutation;
    });
    await act(async () => {
      env.freeReads(); // a resposta velha (pré-toque) chega depois do toque
      await refetch.catch(() => {});
    });
    await waitFor(() => {
      const p = feedPost(client);
      expect(p.supported_by_me).toBe(env.state.supported);
      expect(p.saved_by_me).toBe(env.state.saved);
      expect(p.support_count).toBe(env.state.supported ? 3 : 2);
    });
    expect(result.current.feed.data?.pages).toHaveLength(2);
  },
);

test("um toque de apoio em outro post não cancela a paginação do feed em andamento", async () => {
  const nextPage = deferred();
  apiMock.mockImplementation((path: string) => {
    if (path === "/feed?tab=following")
      return Promise.resolve({ items: [post({ id: "p1" })], next_cursor: "c1", next_page: null });
    if (path.startsWith("/feed?tab=following&cursor=")) return nextPage.promise;
    return Promise.resolve(undefined); // PUT /support
  });
  const { result } = await setup(withFeed(useToggleSupport));
  await waitFor(() => expect(result.current.feed.isSuccess).toBe(true));

  await act(async () => {
    void result.current.feed.fetchNextPage();
  });
  await waitFor(() => expect(result.current.feed.isFetchingNextPage).toBe(true));
  await act(async () => {
    await result.current.toggle.mutateAsync({ postId: "outro", supported: true });
  });
  await act(async () => {
    nextPage.resolve({ items: [post({ id: "p2" })], next_cursor: null, next_page: null });
  });
  await waitFor(() => expect(result.current.feed.data?.pages).toHaveLength(2));
});

// --- demais mutações: o que cada uma invalida -------------------------------------------------

test("criar post invalida os dois feeds e os posts do perfil do autor, e só isso", async () => {
  apiMock.mockResolvedValue(post());
  const { result, client } = await setup(() => useCreatePost());
  client.setQueryData(socialKeys.feed("for_you"), { pages: [], pageParams: [] });
  client.setQueryData(socialKeys.feed("following"), { pages: [], pageParams: [] });
  client.setQueryData(socialKeys.profilePosts("ana"), { pages: [], pageParams: [] });
  client.setQueryData(socialKeys.profilePosts("beto"), { pages: [], pageParams: [] });
  client.setQueryData(socialKeys.blocks, []);
  await act(async () => {
    await result.current.mutateAsync({ kind: "text", body: "Oi", visibility: "public" });
  });
  expect(apiMock).toHaveBeenCalledWith("/posts", {
    method: "POST",
    body: { kind: "text", body: "Oi", visibility: "public" },
  });
  const stale = (key: readonly unknown[]) => client.getQueryState(key)!.isInvalidated;
  expect(stale(socialKeys.feed("for_you"))).toBe(true);
  expect(stale(socialKeys.feed("following"))).toBe(true);
  expect(stale(socialKeys.profilePosts("ana"))).toBe(true);
  expect(stale(socialKeys.profilePosts("beto"))).toBe(false);
  expect(stale(socialKeys.blocks)).toBe(false);
});

test("seguir invalida o perfil e o feed 'Seguindo', não o 'Para você'", async () => {
  apiMock.mockResolvedValue({ status: "accepted" });
  const { result, client } = await setup(() => useFollow());
  client.setQueryData(socialKeys.profile("ana"), { id: "u1" });
  client.setQueryData(socialKeys.profile("beto"), { id: "u2" });
  client.setQueryData(socialKeys.feed("following"), { pages: [], pageParams: [] });
  client.setQueryData(socialKeys.feed("for_you"), { pages: [], pageParams: [] });
  await act(async () => {
    await result.current.mutateAsync("ana");
  });
  expect(apiMock).toHaveBeenCalledWith("/profiles/ana/follow", { method: "PUT" });
  const stale = (key: readonly unknown[]) => client.getQueryState(key)!.isInvalidated;
  expect(stale(socialKeys.profile("ana"))).toBe(true);
  expect(stale(socialKeys.profile("beto"))).toBe(false);
  expect(stale(socialKeys.feed("following"))).toBe(true);
  expect(stale(socialKeys.feed("for_you"))).toBe(false);
});

test("bloquear invalida o que a pessoa podia aparecer, mas não as URLs de arquivo", async () => {
  apiMock.mockResolvedValue(undefined);
  const { result, client } = await setup(() => useBlock());
  client.setQueryData(socialKeys.feed("for_you"), { pages: [], pageParams: [] });
  client.setQueryData(socialKeys.blocks, []);
  client.setQueryData(socialKeys.fileUrl("f1"), "http://api.test/x");
  await act(async () => {
    await result.current.mutateAsync("u9");
  });
  expect(apiMock).toHaveBeenCalledWith("/blocks/u9", { method: "PUT" });
  expect(client.getQueryState(socialKeys.feed("for_you"))!.isInvalidated).toBe(true);
  expect(client.getQueryState(socialKeys.blocks)!.isInvalidated).toBe(true);
  expect(client.getQueryState(socialKeys.fileUrl("f1"))!.isInvalidated).toBe(false);
});

test("bloquear também relê as mensagens e os membros das comunidades, e só isso delas", async () => {
  apiMock.mockResolvedValue(undefined);
  const { result, client } = await setup(() => useBlock());
  const stale = [["messages", "c1"], ["channel-members", "c1"], ["community", "k1", "members"]];
  const kept = [["community", "k1"], ["list", "mine", ""], ["community", "k1", "channels"]];
  for (const key of [...stale, ...kept]) client.setQueryData(["communities", ...key], []);
  await act(async () => void (await result.current.mutateAsync("u9")));
  const invalidated = (key: string[]) => client.getQueryState(["communities", ...key])!.isInvalidated;
  expect(stale.map(invalidated)).toEqual([true, true, true]);
  expect(kept.map(invalidated)).toEqual([false, false, false]);
});

test("responder a questão grava a resposta no post em cache", async () => {
  apiMock.mockResolvedValue({ is_correct: true, correct_index: 1, explanation: "Porque sim" });
  const { result, client } = await setup(() => useAnswerPost());
  const question = { statement: "2+2?", choices: ["3", "4"], my_answer_index: null, correct_index: null, explanation: null };
  seed(client, post({ kind: "question", question, answer_count: 4 }));
  await act(async () => {
    await result.current.mutateAsync({ postId: "p1", choiceIndex: 1 });
  });
  expect(apiMock).toHaveBeenCalledWith("/posts/p1/answer", { method: "POST", body: { choice_index: 1 } });
  const cached = feedPost(client);
  expect(cached.question).toMatchObject({ my_answer_index: 1, correct_index: 1, explanation: "Porque sim" });
  expect(cached.answer_count).toBe(5);
});

test("comentar envia parent_id, soma 1 ao contador e invalida os comentários do post", async () => {
  apiMock.mockResolvedValue({ id: "c1" });
  const { result, client } = await setup(() => useCreateComment());
  seed(client);
  client.setQueryData(socialKeys.comments("p1"), { pages: [], pageParams: [] });
  await act(async () => {
    await result.current.mutateAsync({ postId: "p1", body: "Boa!", parentId: "c0" });
  });
  expect(apiMock).toHaveBeenCalledWith("/posts/p1/comments", {
    method: "POST",
    body: { body: "Boa!", parent_id: "c0" },
  });
  expect(feedPost(client).comment_count).toBe(2);
  expect(client.getQueryState(socialKeys.comments("p1"))!.isInvalidated).toBe(true);
});

test("denunciar envia o corpo combinado e devolve a confirmação", async () => {
  apiMock.mockResolvedValue({ status: "received" });
  const { result } = await setup(() => useReport());
  let out;
  await act(async () => {
    out = await result.current.mutateAsync({ target_type: "post", target_id: "p1", reason: "spam" });
  });
  expect(apiMock).toHaveBeenCalledWith("/reports", {
    method: "POST",
    body: { target_type: "post", target_id: "p1", reason: "spam" },
  });
  expect(out).toEqual({ status: "received" });
});

test("salvar na matéria envia o subject_id e invalida os materiais", async () => {
  apiMock.mockResolvedValue([{ id: "m1" }]);
  const { result, client } = await setup(() => useSaveToSubject());
  client.setQueryData(["materials", "s1", null, ""], []);
  await act(async () => {
    await result.current.mutateAsync({ postId: "p1", subjectId: "s1" });
  });
  expect(apiMock).toHaveBeenCalledWith("/posts/p1/save-to-subject", {
    method: "POST",
    body: { subject_id: "s1" },
  });
  expect(client.getQueryState(["materials", "s1", null, ""])!.isInvalidated).toBe(true);
});

// --- mensagens de erro ---------------------------------------------------------------------

describe("socialErrorMessage", () => {
  test("409 ao salvar na matéria vira 'Já salvo nesta matéria'", () => {
    expect(socialErrorMessage(new ApiError(409, "Este post ja esta nesta materia"), "save-to-subject")).toBe(
      "Já salvo nesta matéria",
    );
  });
  test("422 'Imagem invalida' e 503 do storage têm mensagem própria", () => {
    expect(socialErrorMessage(new ApiError(422, "Imagem invalida"), "save-to-subject")).toMatch(/imagem/i);
    expect(socialErrorMessage(new ApiError(503, "Nao foi possivel copiar o material agora. Tente de novo."), "save-to-subject")).toBe(
      "Não foi possível copiar agora. Tente de novo em instantes.",
    );
  });
  test("403 e 429 mostram a mensagem do servidor", () => {
    const denied = "Informe seu nome de usuario e sua data de nascimento (18 anos ou mais) para seguir";
    expect(socialErrorMessage(new ApiError(403, denied))).toBe(denied);
    expect(socialErrorMessage(new ApiError(429, "Limite de 30 publicacoes em 24 horas. Tente mais tarde."))).toBe(
      "Limite de 30 publicacoes em 24 horas. Tente mais tarde.",
    );
  });
  test("sem mensagem do servidor, cai em textos genéricos em português", () => {
    expect(socialErrorMessage(new ApiError(403, "Erro 403"))).toMatch(/permiss/i);
    expect(socialErrorMessage(new ApiError(429, "Erro 429"))).toMatch(/aguarde/i);
    expect(socialErrorMessage(new ApiError(404, "Post nao encontrado"))).toMatch(/dispon/i);
    expect(socialErrorMessage(new ApiError(422, "Erro 422"))).toMatch(/confira/i);
    expect(socialErrorMessage(new ApiError(0, "Sem conexão com o servidor", true))).toMatch(/conex/i);
    expect(socialErrorMessage(new Error("x"))).toMatch(/tente de novo/i);
  });
});

// --- busca -------------------------------------------------------------------------------

describe("useSearch", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const tick = (ms: number) =>
    act(async () => {
      jest.advanceTimersByTime(ms);
    });

  test("não chama a API com 1 caractere nem só com espaços", async () => {
    const { rerender } = await setup(() => useSearch("a", "all"));
    await tick(1000);
    expect(apiMock).not.toHaveBeenCalled();
    await rerender({});
    const spaces = await setup(() => useSearch("   ", "all"));
    await tick(1000);
    expect(apiMock).not.toHaveBeenCalled();
    expect(spaces.result.current.fetchStatus).toBe("idle");
  });

  test("espera 400 ms parado, usa o texto sem espaços das pontas e o tipo", async () => {
    apiMock.mockResolvedValue({ users: [], posts: [], subjects: [], topics: [], questions: [] });
    let q = "";
    const { rerender } = await setup(() => useSearch(q, "users"));
    q = "  prob ";
    await rerender({});
    await tick(399);
    expect(apiMock).not.toHaveBeenCalled();
    await tick(1);
    expect(urls()).toEqual(["/search?q=prob&type=users"]);

    // Digitar de novo reinicia a espera: só a última versão é consultada.
    apiMock.mockClear();
    q = "probab";
    await rerender({});
    await tick(300);
    q = "probabil";
    await rerender({});
    await tick(300);
    expect(apiMock).not.toHaveBeenCalled();
    await tick(100);
    expect(urls()).toEqual(["/search?q=probabil&type=users"]);
  });

  test("envia o signal de cancelamento e mantém o resultado anterior enquanto busca", async () => {
    const first = { users: [{ username: "ana", display_name: "Ana", avatar_file_id: null }], posts: [], subjects: [], topics: [], questions: [] };
    apiMock.mockResolvedValueOnce(first);
    let q = "ana";
    const { result, rerender } = await setup(() => useSearch(q, "all"));
    await tick(400);
    await waitFor(() => expect(result.current.data).toEqual(first));
    expect(apiMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);

    apiMock.mockReturnValueOnce(new Promise(() => {})); // segunda busca nunca termina
    q = "anabel";
    await rerender({});
    await tick(400);
    expect(result.current.isFetching).toBe(true);
    expect(result.current.data).toEqual(first);
  });

  test("apagar o texto desliga a busca e some com o resultado antigo", async () => {
    apiMock.mockResolvedValue({ users: [], posts: [], subjects: [], topics: [], questions: [] });
    let q = "ana";
    const { result, rerender } = await setup(() => useSearch(q, "all"));
    await tick(400);
    await waitFor(() => expect(result.current.data).toBeTruthy());
    q = "";
    await rerender({});
    expect(result.current.data).toBeUndefined();
    await tick(1000);
    expect(apiMock).toHaveBeenCalledTimes(1);
  });
});
