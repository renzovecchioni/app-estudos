import { act, fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import { Share } from "react-native";

import PostScreen from "@/app/(tabs)/rede/post/[id]";
import { ApiError, api } from "@/api/client";
import { socialKeys } from "@/api/social";
import type { AuthorOut, CommentOut, CommentPage, CommentThread, Me, PostOut } from "@/api/types";

import { renderScreen } from "./helpers/render";

const mockRouter = { replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => ({ id: "p1" }) }));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;

const person = (id: string, username: string, display_name: string): AuthorOut => ({
  id,
  username,
  display_name,
  avatar_file_id: null,
});
const ANA = person("u1", "ana", "Ana");
const BIA = person("u2", "bia", "Bia Lima");
const CAIO = person("u3", "caio", "Caio Reis");
const DANI = person("u4", "dani", "Dani Souza");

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

const post = (over: Partial<PostOut> = {}): PostOut => ({
  id: "p1",
  author: BIA,
  kind: "text",
  title: "Probabilidade condicional",
  body: "Alguem explica P(A|B)?",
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

const comment = (id: string, author: AuthorOut | null, over: Partial<CommentOut> = {}): CommentOut => ({
  id,
  post_id: "p1",
  parent_id: null,
  author,
  body: `Texto ${id}`,
  mark: null,
  status: "visible",
  created_at: "2026-12-23T11:00:00Z",
  ...over,
});
const thread = (id: string, author: AuthorOut | null, replies: CommentOut[] = [], over: Partial<CommentOut> = {}): CommentThread => ({
  ...comment(id, author, over),
  replies: replies.map((r) => ({ ...r, parent_id: id })),
});
const pageOf = (items: CommentThread[], next_cursor: string | null = null): CommentPage => ({ items, next_cursor });

type Call = { path: string; method: string; body?: unknown };
type Handler = unknown | ((call: Call) => unknown);

/** Servidor falso: `GET /me`, o post e os comentários por padrão; o resto por `"MÉTODO caminho"`. */
function serve(world: { me?: Me; post?: PostOut | Error; comments?: CommentPage | (() => CommentPage); routes?: Record<string, Handler> }) {
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    const call: Call = { path, method: init?.method ?? "GET", body: init?.body };
    const key = `${call.method} ${path}`;
    const routes = world.routes ?? {};
    let value: unknown;
    if (key in routes) {
      const h = routes[key];
      value = typeof h === "function" ? (h as (c: Call) => unknown)(call) : h;
    } else if (key === "GET /me") value = world.me ?? me();
    else if (key === "GET /posts/p1") value = world.post ?? post();
    else if (key === "GET /posts/p1/comments") {
      value = typeof world.comments === "function" ? world.comments() : (world.comments ?? pageOf([]));
    } else throw new ApiError(404, "Nao encontrado");
    if (value instanceof Error) throw value;
    return value;
  });
}

const calls = (method: string, path: string) =>
  apiMock.mock.calls.filter(([p, i]) => p === path && (i?.method ?? "GET") === method);

const threadBox = (id: string) => screen.getByTestId(`thread-${id}`);
const commentBox = (id: string) => screen.getByTestId(`comment-${id}`);

let consoleError: jest.SpyInstance;
beforeEach(() => {
  apiMock.mockReset();
  Object.values(mockRouter).forEach((f) => f.mockClear());
  mockRouter.canGoBack.mockReturnValue(true);
  consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  const dup = consoleError.mock.calls.filter((c) => /same key|unique "key"/i.test(String(c[0]) + String(c[1])));
  consoleError.mockRestore();
  expect(dup).toHaveLength(0);
});

// --- leitura ----------------------------------------------------------------------------------

describe("Post: leitura", () => {
  test("abre o post com comentários e respostas indentadas sob o comentário de topo", async () => {
    serve({
      post: post({ comment_count: 3 }),
      comments: pageOf([thread("t1", CAIO, [comment("r1", DANI)]), thread("t2", DANI)]),
    });
    await renderScreen(<PostScreen />);
    expect(await screen.findByText("Alguem explica P(A|B)?")).toBeTruthy();
    expect(screen.getByRole("header", { name: "Publicação" })).toBeTruthy();
    expect(await screen.findByText("Texto t1")).toBeTruthy();
    expect(within(threadBox("t1")).getByText("Texto r1")).toBeTruthy();
    expect(within(threadBox("t2")).queryByText("Texto r1")).toBeNull();
    expect(screen.getByText("Texto t2")).toBeTruthy();
    expect(screen.getByText("3 comentários")).toBeTruthy();
  });

  test("sem comentários diz que ainda não há nenhum", async () => {
    serve({});
    await renderScreen(<PostScreen />);
    expect(await screen.findByText("Nenhum comentário ainda.")).toBeTruthy();
  });

  test("Carregar mais comentários usa o cursor e não repete comentário", async () => {
    serve({
      comments: pageOf([thread("t1", CAIO)], "c 1"),
      routes: { "GET /posts/p1/comments?cursor=c%201": pageOf([thread("t1", CAIO), thread("t2", DANI)]) },
    });
    await renderScreen(<PostScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Carregar mais comentários" }));
    expect(await screen.findByText("Texto t2")).toBeTruthy();
    expect(screen.getAllByText("Texto t1")).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Carregar mais comentários" })).toBeNull());
  });

  test("post inexistente mostra a mensagem de indisponível", async () => {
    serve({ post: new ApiError(404, "Publicacao nao encontrada") });
    await renderScreen(<PostScreen />);
    expect(await screen.findByText("Esta publicação não está disponível")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Voltar" }));
    expect(mockRouter.back).toHaveBeenCalled();
  });

  test.each([
    ["apagado ou ocultado", "Publicacao nao encontrada"],
    ["de quem foi bloqueado", "Post nao encontrado"],
  ])("post %s depois de aberto: some da tela e do cache, mesmo com dado guardado", async (_caso, detail) => {
    let current: PostOut | Error = post();
    serve({ comments: pageOf([thread("t1", CAIO)]), routes: { "GET /posts/p1": () => current } });
    const { client } = await renderScreen(<PostScreen />);
    expect(await screen.findByText("Alguem explica P(A|B)?")).toBeTruthy();
    current = new ApiError(404, detail);
    await act(async () => client.invalidateQueries({ queryKey: socialKeys.post("p1") }));
    expect(await screen.findByText("Esta publicação não está disponível")).toBeTruthy();
    expect(screen.queryByText("Alguem explica P(A|B)?")).toBeNull();
    expect(screen.queryByText("Texto t1")).toBeNull();
    expect(screen.queryByRole("button", { name: "Menu da publicação" })).toBeNull();
    expect(client.getQueryData(socialKeys.post("p1"))).toBeUndefined();
    // Uma releitura que falha por outro motivo não traz o conteúdo antigo de volta.
    current = new ApiError(403, "Sem permissao");
    await act(async () => client.invalidateQueries({ queryKey: socialKeys.post("p1") }));
    expect(await screen.findByText("Sem permissao")).toBeTruthy();
    expect(screen.queryByText("Alguem explica P(A|B)?")).toBeNull();
  });

  test("falha passageira ao reler mantém o post na tela", async () => {
    let current: PostOut | Error = post();
    serve({ routes: { "GET /posts/p1": () => current } });
    const { client } = await renderScreen(<PostScreen />);
    await screen.findByText("Alguem explica P(A|B)?");
    current = new ApiError(429, "Muitas requisicoes");
    await act(async () => client.invalidateQueries({ queryKey: socialKeys.post("p1") }));
    expect(screen.getByText("Alguem explica P(A|B)?")).toBeTruthy();
  });

  test("erro ao carregar mostra Tentar de novo e relê o post", async () => {
    let failure: Error | null = new ApiError(500, "Erro 500");
    serve({ post: undefined, routes: { "GET /posts/p1": () => failure ?? post({ title: "Voltou" }) } });
    await renderScreen(<PostScreen />);
    // o erro 500 é repetido uma vez antes de aparecer
    expect(await screen.findByText("Não foi possível carregar a publicação.", {}, { timeout: 4000 })).toBeTruthy();
    failure = null;
    await fireEvent.press(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Voltou")).toBeTruthy();
    expect(screen.queryByText("Não foi possível carregar a publicação.")).toBeNull();
  });

  test("mostra um indicador acessível enquanto carrega", async () => {
    serve({ routes: { "GET /posts/p1": () => new Promise(() => {}) } });
    await renderScreen(<PostScreen />);
    expect(await screen.findByLabelText("Carregando publicação")).toBeTruthy();
  });

  test("comentário removido com respostas aparece como Comentário removido e sem autor", async () => {
    serve({
      comments: pageOf([thread("t1", null, [comment("r1", DANI)], { body: null, status: "removido" })]),
    });
    await renderScreen(<PostScreen />);
    expect(await screen.findByText("Comentário removido")).toBeTruthy();
    expect(within(threadBox("t1")).getByText("Texto r1")).toBeTruthy();
    expect(within(commentBox("t1")).queryByRole("button", { name: /Responder/ })).toBeNull();
  });

  test("comentário em análise aparece ao autor com o rótulo próprio", async () => {
    serve({ comments: pageOf([thread("t1", ANA, [], { status: "em_analise" })]) });
    await renderScreen(<PostScreen />);
    await screen.findByText("Texto t1");
    expect(within(commentBox("t1")).getByText("Em análise")).toBeTruthy();
  });

  test("texto de comentário é texto puro", async () => {
    serve({ comments: pageOf([thread("t1", CAIO, [], { body: "<b>negrito</b> **x**" })]) });
    await renderScreen(<PostScreen />);
    expect(await screen.findByText("<b>negrito</b> **x**")).toBeTruthy();
  });
});

// --- comentar e responder ----------------------------------------------------------------------

describe("Post: comentar", () => {
  test("comentar envia o texto sem parent_id, limpa o campo e mostra o novo comentário", async () => {
    let threads = [thread("t1", CAIO)];
    serve({
      comments: () => pageOf(threads),
      routes: {
        "POST /posts/p1/comments": (c: Call) => {
          threads = [...threads, thread("t9", ANA, [], { body: (c.body as { body: string }).body })];
          return comment("t9", ANA);
        },
      },
    });
    await renderScreen(<PostScreen />);
    await screen.findByText("Texto t1");
    const field = await screen.findByLabelText("Escreva um comentário");
    expect(screen.getByRole("button", { name: "Comentar" }).props.accessibilityState.disabled).toBe(true);
    await fireEvent.changeText(field, "  Obrigado!  ");
    await fireEvent.press(screen.getByRole("button", { name: "Comentar" }));
    expect(await screen.findByText("Obrigado!")).toBeTruthy();
    expect(calls("POST", "/posts/p1/comments")[0][1].body).toEqual({ body: "Obrigado!" });
    expect(screen.getByLabelText("Escreva um comentário").props.value).toBe("");
  });

  test("o campo limita o comentário a 2000 caracteres", async () => {
    serve({});
    await renderScreen(<PostScreen />);
    expect((await screen.findByLabelText("Escreva um comentário")).props.maxLength).toBe(2000);
  });

  test("responder envia o parent_id do comentário e mostra a quem responde", async () => {
    serve({
      comments: pageOf([thread("t1", CAIO), thread("t2", DANI)]),
      routes: { "POST /posts/p1/comments": comment("t9", ANA) },
    });
    await renderScreen(<PostScreen />);
    await screen.findByText("Texto t2");
    await fireEvent.press(within(commentBox("t2")).getByRole("button", { name: /Responder/ }));
    expect(screen.getByText("Respondendo a Dani Souza")).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Escreva um comentário"), "Concordo");
    await fireEvent.press(screen.getByRole("button", { name: "Enviar resposta" }));
    await waitFor(() => expect(calls("POST", "/posts/p1/comments")).toHaveLength(1));
    expect(calls("POST", "/posts/p1/comments")[0][1].body).toEqual({ body: "Concordo", parent_id: "t2" });
    await waitFor(() => expect(screen.queryByText("Respondendo a Dani Souza")).toBeNull());
  });

  test("responder a uma resposta anexa ao comentário de topo", async () => {
    serve({
      comments: pageOf([thread("t1", CAIO, [comment("r1", DANI)])]),
      routes: { "POST /posts/p1/comments": comment("t9", ANA) },
    });
    await renderScreen(<PostScreen />);
    await screen.findByText("Texto r1");
    await fireEvent.press(within(commentBox("r1")).getByRole("button", { name: /Responder/ }));
    expect(screen.getByText("Respondendo a Dani Souza")).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Escreva um comentário"), "Valeu");
    await fireEvent.press(screen.getByRole("button", { name: "Enviar resposta" }));
    await waitFor(() => expect(calls("POST", "/posts/p1/comments")).toHaveLength(1));
    expect(calls("POST", "/posts/p1/comments")[0][1].body).toEqual({ body: "Valeu", parent_id: "t1" });
  });

  test("responder a uma resposta sob um comentário removido usa o id da resposta como pai", async () => {
    serve({
      comments: pageOf([thread("t1", null, [comment("r1", DANI)], { body: null, status: "removido" })]),
      routes: { "POST /posts/p1/comments": comment("t9", ANA) },
    });
    await renderScreen(<PostScreen />);
    await screen.findByText("Comentário removido");
    await fireEvent.press(within(commentBox("r1")).getByRole("button", { name: /Responder/ }));
    await fireEvent.changeText(screen.getByLabelText("Escreva um comentário"), "Valeu");
    await fireEvent.press(screen.getByRole("button", { name: "Enviar resposta" }));
    await waitFor(() => expect(calls("POST", "/posts/p1/comments")).toHaveLength(1));
    // o servidor só aceita pai legível: o topo removido seria recusado (422)
    expect(calls("POST", "/posts/p1/comments")[0][1].body).toEqual({ body: "Valeu", parent_id: "r1" });
  });

  test("cancelar a resposta volta ao comentário de topo", async () => {
    serve({ comments: pageOf([thread("t1", CAIO)]), routes: { "POST /posts/p1/comments": comment("t9", ANA) } });
    await renderScreen(<PostScreen />);
    await screen.findByText("Texto t1");
    await fireEvent.press(within(commentBox("t1")).getByRole("button", { name: /Responder/ }));
    await fireEvent.press(screen.getByRole("button", { name: "Cancelar resposta" }));
    expect(screen.queryByText(/Respondendo a/)).toBeNull();
    await fireEvent.changeText(screen.getByLabelText("Escreva um comentário"), "Oi");
    await fireEvent.press(screen.getByRole("button", { name: "Comentar" }));
    await waitFor(() => expect(calls("POST", "/posts/p1/comments")).toHaveLength(1));
    expect(calls("POST", "/posts/p1/comments")[0][1].body).toEqual({ body: "Oi" });
  });

  test("erro ao comentar mostra a mensagem em português e mantém o texto", async () => {
    serve({ routes: { "POST /posts/p1/comments": new ApiError(429, "Muitas requisicoes") } });
    await renderScreen(<PostScreen />);
    await fireEvent.changeText(await screen.findByLabelText("Escreva um comentário"), "Oi");
    await fireEvent.press(screen.getByRole("button", { name: "Comentar" }));
    expect(await screen.findByText("Muitas requisicoes")).toBeTruthy();
    expect(screen.getByLabelText("Escreva um comentário").props.value).toBe("Oi");
  });

  test("menor restrito vê o banner no lugar do campo, mas ainda apoia e salva", async () => {
    let supported = false;
    let saved = false;
    serve({
      me: me({ is_restricted_minor: true, birth_date: "2014-01-01" }),
      comments: pageOf([thread("t1", CAIO)]),
      routes: {
        "PUT /posts/p1/support": () => {
          supported = true;
        },
        "PUT /posts/p1/saved": () => {
          saved = true;
        },
        "GET /posts/p1": () =>
          post({ supported_by_me: supported, support_count: supported ? 1 : 0, saved_by_me: saved }),
      },
    });
    await renderScreen(<PostScreen />);
    expect(await screen.findByText(/18 anos ou mais/)).toBeTruthy();
    expect(screen.queryByLabelText("Escreva um comentário")).toBeNull();
    expect(screen.queryByRole("button", { name: "Comentar" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Responder/ })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Apoiar" }));
    await waitFor(() => expect(calls("PUT", "/posts/p1/support")).toHaveLength(1));
    expect(await screen.findByText("1 apoio")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(calls("PUT", "/posts/p1/saved")).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "Salvar" }).props.accessibilityState.selected).toBe(true));
  });
});

// --- apagar comentário --------------------------------------------------------------------------

describe("Post: apagar comentário", () => {
  test("apaga o próprio comentário em dois toques e não oferece apagar o dos outros", async () => {
    let threads = [thread("t1", ANA), thread("t2", CAIO)];
    serve({
      comments: () => pageOf(threads),
      routes: {
        "DELETE /comments/t1": () => {
          threads = threads.filter((t) => t.id !== "t1");
        },
      },
    });
    await renderScreen(<PostScreen />);
    await screen.findByText("Texto t1");
    expect(within(commentBox("t2")).queryByRole("button", { name: /Apagar/ })).toBeNull();
    await fireEvent.press(within(commentBox("t1")).getByRole("button", { name: /Apagar/ }));
    expect(calls("DELETE", "/comments/t1")).toHaveLength(0);
    await fireEvent.press(within(commentBox("t1")).getByRole("button", { name: /Confirmar exclusão/ }));
    await waitFor(() => expect(screen.queryByText("Texto t1")).toBeNull());
    expect(calls("DELETE", "/comments/t1")).toHaveLength(1);
    expect(screen.getByText("Texto t2")).toBeTruthy();
  });

  test("o autor do post apaga o comentário de outra pessoa", async () => {
    let threads = [thread("t2", CAIO)];
    serve({
      post: post({ author: ANA }),
      comments: () => pageOf(threads),
      routes: {
        "DELETE /comments/t2": () => {
          threads = [];
        },
      },
    });
    await renderScreen(<PostScreen />);
    await screen.findByText("Texto t2");
    await fireEvent.press(within(commentBox("t2")).getByRole("button", { name: /Apagar/ }));
    await fireEvent.press(within(commentBox("t2")).getByRole("button", { name: /Confirmar exclusão/ }));
    await waitFor(() => expect(screen.queryByText("Texto t2")).toBeNull());
    expect(calls("DELETE", "/comments/t2")).toHaveLength(1);
  });

  test("erro ao apagar mostra a mensagem e mantém o comentário", async () => {
    serve({
      comments: pageOf([thread("t1", ANA)]),
      routes: { "DELETE /comments/t1": new ApiError(404, "Comentario nao encontrado") },
    });
    await renderScreen(<PostScreen />);
    await screen.findByText("Texto t1");
    await fireEvent.press(within(commentBox("t1")).getByRole("button", { name: /Apagar/ }));
    await fireEvent.press(within(commentBox("t1")).getByRole("button", { name: /Confirmar exclusão/ }));
    expect(await screen.findByText("Isto não está mais disponível.")).toBeTruthy();
    expect(screen.getByText("Texto t1")).toBeTruthy();
  });
});

// --- marcas -------------------------------------------------------------------------------------

describe("Post: marcas em dúvida", () => {
  const doubt = (over: Partial<PostOut> = {}) => post({ kind: "doubt", author: ANA, ...over });

  test("o autor de uma dúvida vê Marcar como útil e Aceitar solução", async () => {
    serve({ post: doubt(), comments: pageOf([thread("t1", CAIO)]) });
    await renderScreen(<PostScreen />);
    await screen.findByText("Texto t1");
    const box = commentBox("t1");
    expect(within(box).getByRole("button", { name: /Marcar como útil/ })).toBeTruthy();
    expect(within(box).getByRole("button", { name: /Aceitar solução/ })).toBeTruthy();
  });

  test("quem não é o autor da dúvida não vê os controles", async () => {
    serve({ post: doubt({ author: BIA }), comments: pageOf([thread("t1", CAIO)]) });
    await renderScreen(<PostScreen />);
    await screen.findByText("Texto t1");
    await screen.findByLabelText("Escreva um comentário");
    expect(screen.queryByRole("button", { name: /Marcar como útil/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Aceitar solução/ })).toBeNull();
  });

  test("o autor de um post que não é dúvida não vê os controles", async () => {
    serve({ post: post({ kind: "text", author: ANA }), comments: pageOf([thread("t1", CAIO)]) });
    await renderScreen(<PostScreen />);
    await screen.findByText("Texto t1");
    expect(screen.queryByRole("button", { name: /Marcar como útil/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Aceitar solução/ })).toBeNull();
  });

  test("marcar como útil envia a marca e mostra o selo Útil com texto e ícone", async () => {
    let marked: string | null = null;
    serve({
      post: doubt(),
      comments: () => pageOf([thread("t1", CAIO, [], { mark: marked as "helpful" | null })]),
      routes: {
        "PUT /comments/t1/mark": (c: Call) => {
          marked = (c.body as { mark: string }).mark;
          return comment("t1", CAIO, { mark: "helpful" });
        },
      },
    });
    await renderScreen(<PostScreen />);
    await screen.findByText("Texto t1");
    await fireEvent.press(within(commentBox("t1")).getByRole("button", { name: /Marcar como útil/ }));
    const badge = await screen.findByTestId("mark-helpful");
    expect(within(badge).getByText("Útil")).toBeTruthy();
    expect(within(badge).getByTestId("mark-icon-helpful")).toBeTruthy();
    expect(calls("PUT", "/comments/t1/mark")[0][1].body).toEqual({ mark: "helpful" });
    // marcar de novo limpa
    await fireEvent.press(within(commentBox("t1")).getByRole("button", { name: /Remover marca de útil/ }));
    await waitFor(() => expect(calls("PUT", "/comments/t1/mark")).toHaveLength(2));
    expect(calls("PUT", "/comments/t1/mark")[1][1].body).toEqual({ mark: null });
  });

  test("aceitar uma solução troca o selo da anterior e o selo tem texto, não só cor", async () => {
    let accepted = "t1";
    serve({
      post: doubt(),
      comments: () =>
        pageOf([
          thread("t1", CAIO, [], { mark: accepted === "t1" ? "accepted" : null }),
          thread("t2", DANI, [], { mark: accepted === "t2" ? "accepted" : null }),
        ]),
      routes: {
        "PUT /comments/t2/mark": () => {
          accepted = "t2";
          return comment("t2", DANI, { mark: "accepted" });
        },
      },
    });
    await renderScreen(<PostScreen />);
    await screen.findByText("Texto t2");
    const first = await screen.findByTestId("mark-accepted");
    expect(within(commentBox("t1")).getByTestId("mark-accepted")).toBe(first);
    expect(within(first).getByText("Solução aceita")).toBeTruthy();
    expect(within(first).getByTestId("mark-icon-accepted")).toBeTruthy();

    await fireEvent.press(within(commentBox("t2")).getByRole("button", { name: /Aceitar solução/ }));
    await waitFor(() => expect(within(commentBox("t2")).queryByText("Solução aceita")).toBeTruthy());
    expect(within(commentBox("t1")).queryByText("Solução aceita")).toBeNull();
    expect(screen.getAllByText("Solução aceita")).toHaveLength(1);
    expect(calls("PUT", "/comments/t2/mark")[0][1].body).toEqual({ mark: "accepted" });
  });

  test("qualquer pessoa vê os selos de um comentário marcado", async () => {
    serve({
      post: doubt({ author: BIA }),
      comments: pageOf([thread("t1", CAIO, [], { mark: "accepted" }), thread("t2", DANI, [], { mark: "helpful" })]),
    });
    await renderScreen(<PostScreen />);
    expect(await screen.findByText("Solução aceita")).toBeTruthy();
    expect(screen.getByText("Útil")).toBeTruthy();
  });

  test("erro ao marcar mostra a mensagem", async () => {
    serve({
      post: doubt(),
      comments: pageOf([thread("t1", CAIO)]),
      routes: { "PUT /comments/t1/mark": new ApiError(404, "Comentario nao encontrado") },
    });
    await renderScreen(<PostScreen />);
    await screen.findByText("Texto t1");
    await fireEvent.press(within(commentBox("t1")).getByRole("button", { name: /Aceitar solução/ }));
    expect(await screen.findByText("Isto não está mais disponível.")).toBeTruthy();
  });
});

// --- ações da publicação -------------------------------------------------------------------------

describe("Post: ações", () => {
  test("Apoiar muda o cartão e enviar de novo desfaz", async () => {
    let supported = false;
    serve({
      routes: {
        "PUT /posts/p1/support": () => {
          supported = true;
        },
        "DELETE /posts/p1/support": () => {
          supported = false;
        },
        "GET /posts/p1": () => post({ supported_by_me: supported, support_count: supported ? 1 : 0 }),
      },
    });
    await renderScreen(<PostScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Apoiar" }));
    expect(await screen.findByText("1 apoio")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Apoiar" }).props.accessibilityState.selected).toBe(true);
    await waitFor(() => expect(calls("PUT", "/posts/p1/support")).toHaveLength(1));
    await fireEvent.press(screen.getByRole("button", { name: "Apoiar" }));
    await waitFor(() => expect(calls("DELETE", "/posts/p1/support")).toHaveLength(1));
    expect(await screen.findByText("0 apoios")).toBeTruthy();
  });

  test("Salvar usa o marcador e não a cópia para a matéria", async () => {
    let saved = false;
    serve({
      routes: {
        "PUT /posts/p1/saved": () => {
          saved = true;
        },
        "GET /posts/p1": () => post({ saved_by_me: saved }),
      },
    });
    await renderScreen(<PostScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(calls("PUT", "/posts/p1/saved")).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "Salvar" }).props.accessibilityState.selected).toBe(true));
    expect(calls("POST", "/posts/p1/save-to-subject")).toHaveLength(0);
  });

  test("Salvar na matéria abre a folha de matérias", async () => {
    serve({ routes: { "GET /learn/subjects": [{ subject_id: "s1", name: "Física" }] } });
    await renderScreen(<PostScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Salvar na matéria" }));
    expect(await screen.findByRole("button", { name: "Salvar em Física" })).toBeTruthy();
  });

  test("Compartilhar aparece em post público e abre o compartilhamento do sistema", async () => {
    const spy = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction", activityType: undefined });
    serve({});
    await renderScreen(<PostScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Compartilhar" }));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    expect(spy.mock.calls[0][0].message).toContain("— @bia");
    spy.mockRestore();
  });

  test("Compartilhar não aparece em post só para seguidores", async () => {
    serve({ post: post({ audience: "followers", visibility: "followers" }) });
    await renderScreen(<PostScreen />);
    await screen.findByRole("button", { name: "Apoiar" });
    expect(screen.queryByRole("button", { name: "Compartilhar" })).toBeNull();
  });
});

// --- menu: denunciar, bloquear, apagar ---------------------------------------------------------------

describe("Post: menu", () => {
  const openMenu = async () => fireEvent.press(await screen.findByRole("button", { name: "Menu da publicação" }));

  test("denunciar: escolhe o motivo, escreve detalhes e confirma Denúncia enviada", async () => {
    serve({ routes: { "POST /reports": { status: "received" } } });
    await renderScreen(<PostScreen />);
    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "Denunciar" }));
    expect(screen.getByRole("button", { name: "Enviar denúncia" }).props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByRole("button", { name: "Spam" }));
    expect(screen.getByRole("button", { name: "Spam" }).props.accessibilityState.selected).toBe(true);
    const details = screen.getByLabelText("Detalhes (opcional)");
    expect(details.props.maxLength).toBe(500);
    await fireEvent.changeText(details, "  Propaganda repetida  ");
    await fireEvent.press(screen.getByRole("button", { name: "Enviar denúncia" }));
    expect(await screen.findByText("Denúncia enviada")).toBeTruthy();
    // Sem equipe nem painel de moderação (ADR 0008): o aviso não promete análise, prazo nem resposta.
    expect(screen.getByText("Recebemos o seu aviso.")).toBeTruthy();
    expect(screen.queryByText(/equipe|analis|prazo|retorn/i)).toBeNull();
    expect(calls("POST", "/reports")[0][1].body).toEqual({
      target_type: "post",
      target_id: "p1",
      reason: "spam",
      details: "Propaganda repetida",
    });
  });

  test("os cinco motivos estão disponíveis e detalhes vazios não são enviados", async () => {
    serve({ routes: { "POST /reports": { status: "received" } } });
    await renderScreen(<PostScreen />);
    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "Denunciar" }));
    for (const label of ["Spam", "Abuso", "Conteúdo inadequado", "Menor de idade", "Outro"]) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
    await fireEvent.press(screen.getByRole("button", { name: "Abuso" }));
    await fireEvent.press(screen.getByRole("button", { name: "Enviar denúncia" }));
    await screen.findByText("Denúncia enviada");
    expect(calls("POST", "/reports")[0][1].body).toEqual({ target_type: "post", target_id: "p1", reason: "abuso" });
  });

  test("denúncia limitada (429) mostra a mensagem do servidor e deixa tentar de novo", async () => {
    serve({ routes: { "POST /reports": new ApiError(429, "Muitas denuncias") } });
    await renderScreen(<PostScreen />);
    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "Denunciar" }));
    await fireEvent.press(screen.getByRole("button", { name: "Outro" }));
    await fireEvent.press(screen.getByRole("button", { name: "Enviar denúncia" }));
    expect(await screen.findByText("Muitas denuncias")).toBeTruthy();
    expect(screen.queryByText("Denúncia enviada")).toBeNull();
    expect(screen.getByRole("button", { name: "Enviar denúncia" }).props.accessibilityState.disabled).toBe(false);
  });

  test("denunciar um comentário envia target_type comment", async () => {
    serve({ comments: pageOf([thread("t1", CAIO)]), routes: { "POST /reports": { status: "received" } } });
    await renderScreen(<PostScreen />);
    await screen.findByText("Texto t1");
    await fireEvent.press(within(commentBox("t1")).getByRole("button", { name: /Denunciar/ }));
    await fireEvent.press(screen.getByRole("button", { name: "Conteúdo inadequado" }));
    await fireEvent.press(screen.getByRole("button", { name: "Enviar denúncia" }));
    expect(await screen.findByText("Denúncia enviada")).toBeTruthy();
    expect(calls("POST", "/reports")[0][1].body).toEqual({
      target_type: "comment",
      target_id: "t1",
      reason: "inadequado",
    });
  });

  test("não há Denunciar no próprio comentário", async () => {
    serve({ comments: pageOf([thread("t1", ANA)]) });
    await renderScreen(<PostScreen />);
    await screen.findByText("Texto t1");
    expect(within(commentBox("t1")).queryByRole("button", { name: /Denunciar/ })).toBeNull();
  });

  test("bloquear pede confirmação e só depois bloqueia e volta ao feed", async () => {
    serve({ routes: { "PUT /blocks/u2": undefined } });
    await renderScreen(<PostScreen />);
    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "Bloquear @bia" }));
    expect(calls("PUT", "/blocks/u2")).toHaveLength(0);
    expect(screen.getByText(/deixam de ver/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Confirmar bloqueio" }));
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalledTimes(1));
    expect(calls("PUT", "/blocks/u2")).toHaveLength(1);
  });

  test("cancelar o bloqueio não bloqueia", async () => {
    serve({ routes: { "PUT /blocks/u2": undefined } });
    await renderScreen(<PostScreen />);
    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "Bloquear @bia" }));
    await fireEvent.press(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("button", { name: "Confirmar bloqueio" })).toBeNull();
    expect(calls("PUT", "/blocks/u2")).toHaveLength(0);
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  test("sem tela anterior, bloquear leva ao feed", async () => {
    mockRouter.canGoBack.mockReturnValue(false);
    serve({ routes: { "PUT /blocks/u2": undefined } });
    await renderScreen(<PostScreen />);
    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "Bloquear @bia" }));
    await fireEvent.press(screen.getByRole("button", { name: "Confirmar bloqueio" }));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/rede"));
  });

  test("erro ao bloquear mostra a mensagem e não sai da tela", async () => {
    serve({ routes: { "PUT /blocks/u2": new ApiError(429, "Muitas requisicoes") } });
    await renderScreen(<PostScreen />);
    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "Bloquear @bia" }));
    await fireEvent.press(screen.getByRole("button", { name: "Confirmar bloqueio" }));
    expect(await screen.findByText("Muitas requisicoes")).toBeTruthy();
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  test("enquanto o bloqueio está em andamento o painel não fecha nem cancela", async () => {
    let finish!: () => void;
    serve({ routes: { "PUT /blocks/u2": () => new Promise<void>((resolve) => (finish = () => resolve())) } });
    await renderScreen(<PostScreen />);
    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "Bloquear @bia" }));
    await fireEvent.press(screen.getByRole("button", { name: "Confirmar bloqueio" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Cancelar" }).props.accessibilityState.disabled).toBe(true),
    );
    await fireEvent.press(screen.getByRole("button", { name: "Cancelar" }));
    await fireEvent.press(screen.getByRole("button", { name: "Fechar painel" }));
    await fireEvent(screen.getByTestId("sheet"), "requestClose"); // botão voltar do Android
    expect(screen.getByRole("button", { name: "Confirmar bloqueio" })).toBeTruthy();
    await act(async () => finish());
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("button", { name: "Confirmar bloqueio" })).toBeNull();
  });

  test("bloquear sai da tela sem esperar as releituras da Rede", async () => {
    let blocked = false;
    serve({
      routes: {
        "PUT /blocks/u2": () => void (blocked = true),
        "GET /posts/p1": () => (blocked ? new Promise(() => {}) : post()),
      },
    });
    await renderScreen(<PostScreen />);
    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "Bloquear @bia" }));
    await fireEvent.press(screen.getByRole("button", { name: "Confirmar bloqueio" }));
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalledTimes(1));
  });

  test("depois de um erro no bloqueio o painel volta a fechar", async () => {
    serve({ routes: { "PUT /blocks/u2": new ApiError(429, "Muitas requisicoes") } });
    await renderScreen(<PostScreen />);
    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "Bloquear @bia" }));
    await fireEvent.press(screen.getByRole("button", { name: "Confirmar bloqueio" }));
    await screen.findByText("Muitas requisicoes");
    await fireEvent.press(screen.getByRole("button", { name: "Fechar painel" }));
    expect(screen.queryByRole("button", { name: "Confirmar bloqueio" })).toBeNull();
  });

  test("bloquear o autor de um comentário: confirma, chama PUT /blocks/{id} e o comentário some", async () => {
    let blocked = false;
    serve({
      comments: () => pageOf(blocked ? [thread("t2", DANI)] : [thread("t1", CAIO), thread("t2", DANI)]),
      routes: { "PUT /blocks/u3": () => void (blocked = true) },
    });
    await renderScreen(<PostScreen />);
    await screen.findByText("Texto t1");
    await fireEvent.press(
      await within(commentBox("t1")).findByRole("button", { name: "Bloquear @caio: comentário de Caio Reis" }),
    );
    expect(calls("PUT", "/blocks/u3")).toHaveLength(0);
    expect(screen.getByRole("header", { name: "Bloquear @caio?" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Confirmar bloqueio" }));
    await waitFor(() => expect(screen.queryByText("Texto t1")).toBeNull());
    expect(calls("PUT", "/blocks/u3")).toHaveLength(1);
    // Continua na publicação, que é de outra pessoa, com o painel fechado.
    expect(screen.getByText("Texto t2")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirmar bloqueio" })).toBeNull();
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  test("bloquear também aparece em resposta, e nunca no próprio comentário nem no removido", async () => {
    serve({
      comments: pageOf([
        thread("t1", ANA, [comment("r1", DANI)]),
        thread("t2", null, [comment("r2", CAIO)], { body: null, status: "removido" }),
      ]),
    });
    await renderScreen(<PostScreen />);
    await screen.findByText("Texto r1");
    expect(await within(commentBox("r1")).findByRole("button", { name: /^Bloquear @dani/ })).toBeTruthy();
    expect(within(commentBox("t1")).queryByRole("button", { name: /^Bloquear/ })).toBeNull();
    expect(within(commentBox("t2")).queryByRole("button", { name: /^Bloquear/ })).toBeNull();
  });

  test("apagar a publicação exige dois toques e volta ao feed", async () => {
    serve({ post: post({ author: ANA }), routes: { "DELETE /posts/p1": undefined } });
    await renderScreen(<PostScreen />);
    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "Apagar publicação" }));
    expect(calls("DELETE", "/posts/p1")).toHaveLength(0);
    await fireEvent.press(screen.getByRole("button", { name: "Confirmar exclusão da publicação" }));
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalledTimes(1));
    expect(calls("DELETE", "/posts/p1")).toHaveLength(1);
  });

  test("no próprio post o menu só tem Apagar", async () => {
    serve({ post: post({ author: ANA }) });
    await renderScreen(<PostScreen />);
    await openMenu();
    expect(await screen.findByRole("button", { name: "Apagar publicação" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Denunciar" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Bloquear/ })).toBeNull();
  });

  test("no post de outra pessoa o menu só tem Denunciar e Bloquear", async () => {
    serve({});
    await renderScreen(<PostScreen />);
    await openMenu();
    expect(await screen.findByRole("button", { name: "Denunciar" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Bloquear @bia" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Apagar publicação" })).toBeNull();
  });

  test("erro ao apagar a publicação mostra a mensagem e fica na tela", async () => {
    serve({ post: post({ author: ANA }), routes: { "DELETE /posts/p1": new ApiError(404, "Publicacao nao encontrada") } });
    await renderScreen(<PostScreen />);
    await openMenu();
    await fireEvent.press(screen.getByRole("button", { name: "Apagar publicação" }));
    await fireEvent.press(screen.getByRole("button", { name: "Confirmar exclusão da publicação" }));
    expect(await screen.findByText("Isto não está mais disponível.")).toBeTruthy();
    expect(mockRouter.back).not.toHaveBeenCalled();
  });
});
