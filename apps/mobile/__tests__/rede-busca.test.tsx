import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";

import { ApiError, api } from "@/api/client";
import type { PostOut, QuestionHit, SearchOut, SubjectHit, TopicHit, UserHit } from "@/api/types";
import BuscaScreen from "@/app/(tabs)/rede/busca";
import { postHref, profileHref, requestsHref, searchHref } from "@/features/rede/routes";

import { renderScreen, router } from "./helpers/render";

jest.mock("expo-router", () => ({ useRouter: () => require("./helpers/render").router }));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;

const user = (username: string, name: string | null = null): UserHit => ({
  username,
  display_name: name,
  avatar_file_id: null,
});
const post = (id: string, title: string): PostOut => ({
  id,
  author: { id: "u2", username: "bia", display_name: "Bia Lima", avatar_file_id: null },
  kind: "text",
  title,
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
});
const subject = (id: string, name: string): SubjectHit => ({ id, name });
const topic = (id: string, name: string, subjectId: string, subjectName: string): TopicHit => ({
  id,
  name,
  subject_id: subjectId,
  subject_name: subjectName,
});
const question = (id: string, excerpt: string): QuestionHit => ({
  id,
  topic_id: "t1",
  statement_excerpt: excerpt,
  subject_name: "Probabilidade",
});
const result = (over: Partial<SearchOut> = {}): SearchOut => ({
  users: [],
  posts: [],
  subjects: [],
  topics: [],
  questions: [],
  ...over,
});

const url = (q: string, type: string) => `/search?q=${encodeURIComponent(q)}&type=${type}`;
const searchCalls = () =>
  apiMock.mock.calls.map(([path]) => String(path)).filter((p) => p.startsWith("/search"));

type Routes = Record<string, SearchOut | Error | (() => Promise<SearchOut>)>;

/** Responde `/enrollments` e cada `/search?...` pela tabela; caminho fora dela falha o teste. */
function serve(routes: Routes, enrolled: string[] = []) {
  apiMock.mockImplementation(async (path: string) => {
    if (path === "/enrollments") return enrolled.map((id) => ({ subject_id: id, daily_minutes: 20 }));
    if (path in routes) {
      const r = routes[path];
      if (r instanceof Error) throw r;
      return typeof r === "function" ? r() : r;
    }
    throw new Error(`rota inesperada ${path}`);
  });
}

/** Digita sem deixar o debounce passar (a consulta ainda é a do termo anterior). */
async function typeOnly(text: string) {
  await fireEvent.changeText(screen.getByLabelText("Buscar na Rede"), text);
}

/** Deixa o debounce de 400 ms passar. */
async function settle() {
  await act(async () => {
    jest.advanceTimersByTime(400);
  });
}

/** Digita e deixa o debounce passar. */
async function type(text: string) {
  await typeOnly(text);
  await settle();
}

beforeEach(() => {
  jest.useFakeTimers();
  apiMock.mockReset();
  router.push.mockReset();
});
afterEach(() => jest.useRealTimers());

describe("campo e instrução", () => {
  test("começa com a instrução, foco automático e limite de 80 caracteres", async () => {
    serve({});
    await renderScreen(<BuscaScreen />);
    const input = screen.getByLabelText("Buscar na Rede");
    expect(input.props.autoFocus).toBe(true);
    expect(input.props.maxLength).toBe(80);
    expect(screen.getByText("Digite ao menos 2 letras")).toBeTruthy();
    expect(searchCalls()).toEqual([]);
  });

  test("1 caractere não chama a API e mostra a instrução", async () => {
    serve({});
    await renderScreen(<BuscaScreen />);
    await type("a");
    await act(async () => {
      jest.advanceTimersByTime(2000);
    });
    expect(searchCalls()).toEqual([]);
    expect(screen.getByText("Digite ao menos 2 letras")).toBeTruthy();
  });

  test("espaços não contam: ' a ' também não chama", async () => {
    serve({});
    await renderScreen(<BuscaScreen />);
    await type("  a ");
    expect(searchCalls()).toEqual([]);
    expect(screen.getByText("Digite ao menos 2 letras")).toBeTruthy();
  });

  test("a tela envia o que foi digitado, com ou sem acento (o servidor normaliza)", async () => {
    serve({
      [url("física", "all")]: result({ subjects: [subject("s1", "Física")] }),
      [url("fisica", "all")]: result({ subjects: [subject("s1", "Física")] }),
    });
    await renderScreen(<BuscaScreen />);
    await type("física");
    await screen.findByText("Física");
    await type("fisica");
    await waitFor(() => expect(searchCalls()).toEqual([url("física", "all"), url("fisica", "all")]));
  });

  test("o termo é enviado como texto puro, sem interpretar % nem _", async () => {
    serve({ [url("100%_<b>", "all")]: result() });
    await renderScreen(<BuscaScreen />);
    await type("100%_<b>");
    await waitFor(() => expect(searchCalls()).toEqual([url("100%_<b>", "all")]));
  });
});

describe("filtros", () => {
  test("cada filtro manda o type certo; Matérias consulta subjects e topics", async () => {
    serve({
      [url("prob", "all")]: result(),
      [url("prob", "users")]: result(),
      [url("prob", "posts")]: result(),
      [url("prob", "subjects")]: result(),
      [url("prob", "topics")]: result(),
      [url("prob", "questions")]: result(),
    });
    await renderScreen(<BuscaScreen />);
    await type("prob");
    await waitFor(() => expect(searchCalls()).toEqual([url("prob", "all")]));

    for (const [label, types] of [
      ["Pessoas", ["users"]],
      ["Publicações", ["posts"]],
      ["Matérias", ["subjects", "topics"]],
      ["Questões", ["questions"]],
    ] as const) {
      apiMock.mockClear();
      await fireEvent.press(screen.getByRole("tab", { name: label }));
      await waitFor(() => expect(searchCalls().sort()).toEqual(types.map((t) => url("prob", t)).sort()));
    }

    apiMock.mockClear();
    await fireEvent.press(screen.getByRole("tab", { name: "Tudo" }));
    // Tudo já estava no cache: só confere que não pede o tipo errado.
    expect(searchCalls().every((p) => p === url("prob", "all"))).toBe(true);
  });
});

describe("resultados", () => {
  test("cada seção só aparece quando tem itens", async () => {
    serve({ [url("bia", "all")]: result({ users: [user("bia", "Bia Lima")] }) });
    await renderScreen(<BuscaScreen />);
    await type("bia");
    expect(await screen.findByRole("header", { name: "Pessoas" })).toBeTruthy();
    expect(screen.queryByRole("header", { name: "Publicações" })).toBeNull();
    expect(screen.queryByRole("header", { name: "Matérias" })).toBeNull();
    expect(screen.queryByRole("header", { name: "Questões" })).toBeNull();
  });

  test("mostra todas as seções quando a API traz itens de todos os tipos", async () => {
    serve({
      [url("prob", "all")]: result({
        users: [user("probbie")],
        posts: [post("p1", "Titulo p1")],
        subjects: [subject("s1", "Probabilidade")],
        topics: [topic("t1", "Probabilidade condicional", "s1", "Probabilidade")],
        questions: [question("q1", "Qual a probabilidade de sair cara?")],
      }),
    });
    await renderScreen(<BuscaScreen />);
    await type("prob");
    for (const title of ["Pessoas", "Publicações", "Matérias", "Questões"]) {
      expect(await screen.findByRole("header", { name: title })).toBeTruthy();
    }
    expect(screen.getByText("Probabilidade condicional")).toBeTruthy();
    expect(screen.getByText("Qual a probabilidade de sair cara?")).toBeTruthy();
  });

  test("itens repetidos pela API aparecem uma vez só", async () => {
    serve({
      [url("bia", "all")]: result({
        users: [user("bia", "Beatriz Souza"), user("bia", "Beatriz Souza")],
        posts: [post("p1", "Titulo p1"), post("p1", "Titulo p1")],
        subjects: [subject("s1", "Biologia"), subject("s1", "Biologia")],
        questions: [question("q1", "Enunciado um"), question("q1", "Enunciado um")],
      }),
    });
    await renderScreen(<BuscaScreen />);
    await type("bia");
    await screen.findByText("Beatriz Souza");
    expect(screen.getAllByText("Beatriz Souza")).toHaveLength(1);
    expect(screen.getAllByText("Titulo p1")).toHaveLength(1);
    expect(screen.getAllByText("Biologia")).toHaveLength(1);
    expect(screen.getAllByText("Enunciado um")).toHaveLength(1);
  });

  test("toque em pessoa abre o perfil", async () => {
    serve({ [url("bia", "all")]: result({ users: [user("bia", "Bia Lima")] }) });
    await renderScreen(<BuscaScreen />);
    await type("bia");
    await fireEvent.press(await screen.findByRole("button", { name: "Ver perfil de Bia Lima" }));
    expect(router.push).toHaveBeenLastCalledWith("/rede/perfil/bia");
  });

  test("toque na publicação abre a tela do post", async () => {
    serve({ [url("fis", "all")]: result({ posts: [post("p1", "Titulo p1")] }) });
    await renderScreen(<BuscaScreen />);
    await type("fis");
    await fireEvent.press(await screen.findByRole("button", { name: /Abrir publicação de Bia Lima/ }));
    expect(router.push).toHaveBeenLastCalledWith("/rede/post/p1");
  });

  test("matéria não matriculada abre adicionar com a matéria; matriculada abre o dashboard", async () => {
    serve(
      {
        [url("fis", "all")]: result({
          subjects: [subject("s-fis", "Física"), subject("s-qui", "Físico-química")],
        }),
      },
      ["s-fis"],
    );
    await renderScreen(<BuscaScreen />);
    await type("fis");
    await screen.findByText("Físico-química");
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith("/enrollments"));
    await act(async () => {});

    await fireEvent.press(screen.getByRole("button", { name: "Física" }));
    expect(router.push).toHaveBeenLastCalledWith({
      pathname: "/aprender/[subjectId]",
      params: { subjectId: "s-fis" },
    });
    await fireEvent.press(screen.getByRole("button", { name: "Físico-química" }));
    expect(router.push).toHaveBeenLastCalledWith({
      pathname: "/aprender/adicionar",
      params: { q: "Físico-química", subjectId: "s-qui" },
    });
  });

  test("assunto abre pela matéria dele (adicionar pré-selecionado ou dashboard)", async () => {
    serve(
      {
        [url("cond", "all")]: result({
          topics: [
            topic("t1", "Probabilidade condicional", "s-prob", "Probabilidade"),
            topic("t2", "Condicionais", "s-lin", "Lógica"),
          ],
        }),
      },
      ["s-prob"],
    );
    await renderScreen(<BuscaScreen />);
    await type("cond");
    await screen.findByText("Condicionais");
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith("/enrollments"));
    await act(async () => {});

    await fireEvent.press(screen.getByRole("button", { name: /Probabilidade condicional/ }));
    expect(router.push).toHaveBeenLastCalledWith({
      pathname: "/aprender/[subjectId]",
      params: { subjectId: "s-prob" },
    });
    await fireEvent.press(screen.getByRole("button", { name: /Condicionais/ }));
    expect(router.push).toHaveBeenLastCalledWith({
      pathname: "/aprender/adicionar",
      params: { q: "Lógica", subjectId: "s-lin" },
    });
  });

  test("toque na questão abre /sessao com uma fila de um item", async () => {
    serve({ [url("cara", "all")]: result({ questions: [question("q1", "Qual a chance de sair cara?")] }) });
    await renderScreen(<BuscaScreen />);
    await type("cara");
    await fireEvent.press(await screen.findByRole("button", { name: /Qual a chance de sair cara\?/ }));
    expect(router.push).toHaveBeenLastCalledWith({
      pathname: "/sessao",
      params: {
        queue: JSON.stringify([{ questionId: "q1", topicName: "Probabilidade", kind: "new" }]),
      },
    });
  });

  test("texto de usuário aparece como texto puro", async () => {
    serve({ [url("bia", "all")]: result({ users: [user("bia", "<b>Bia</b> **Lima**")] }) });
    await renderScreen(<BuscaScreen />);
    await type("bia");
    expect(await screen.findByText("<b>Bia</b> **Lima**")).toBeTruthy();
  });
});

describe("estados", () => {
  test("mostra carregando enquanto a resposta não chega", async () => {
    let release!: (v: SearchOut) => void;
    serve({ [url("bia", "all")]: () => new Promise<SearchOut>((r) => (release = r)) });
    await renderScreen(<BuscaScreen />);
    await type("bia");
    expect(await screen.findByLabelText("Buscando")).toBeTruthy();
    await act(async () => release(result({ users: [user("bia", "Bia Lima")] })));
    expect(await screen.findByText("Bia Lima")).toBeTruthy();
    expect(screen.queryByLabelText("Buscando")).toBeNull();
  });

  test("sem resultados diz o que não encontrou, com o termo como texto puro", async () => {
    serve({ [url("zzz <i>", "all")]: result() });
    await renderScreen(<BuscaScreen />);
    await type("zzz <i>");
    expect(await screen.findByText("Nada encontrado para “zzz <i>”")).toBeTruthy();
  });

  test("enquanto a busca nova carrega, o vazio da anterior não vira 'Nada encontrado' do termo novo", async () => {
    let release!: (v: SearchOut) => void;
    serve({
      [url("zz", "all")]: result(),
      [url("zzz", "all")]: () => new Promise<SearchOut>((r) => (release = r)),
    });
    await renderScreen(<BuscaScreen />);
    await type("zz");
    expect(await screen.findByText("Nada encontrado para “zz”")).toBeTruthy();
    await type("zzz");
    await waitFor(() => expect(searchCalls()).toEqual([url("zz", "all"), url("zzz", "all")]));
    expect(screen.queryByText(/Nada encontrado/)).toBeNull();
    expect(screen.getByLabelText("Buscando")).toBeTruthy();
    await act(async () => release(result()));
    expect(await screen.findByText("Nada encontrado para “zzz”")).toBeTruthy();
  });

  test("durante o debounce o vazio da busca anterior não aparece com o termo novo", async () => {
    serve({ [url("zz", "all")]: result(), [url("zzz", "all")]: result() });
    await renderScreen(<BuscaScreen />);
    await type("zz");
    expect(await screen.findByText("Nada encontrado para “zz”")).toBeTruthy();
    await typeOnly("zzz"); // o timer de 400 ms não avançou
    expect(screen.queryByText(/Nada encontrado/)).toBeNull();
    expect(screen.getByLabelText("Buscando")).toBeTruthy();
    await settle();
    expect(await screen.findByText("Nada encontrado para “zzz”")).toBeTruthy();
  });

  test("durante o debounce o erro da busca anterior não fica visível", async () => {
    serve({
      [url("bia", "all")]: new ApiError(400, "consulta invalida"),
      [url("bian", "all")]: result({ users: [user("bian", "Bianca")] }),
    });
    await renderScreen(<BuscaScreen />);
    await type("bia");
    expect(await screen.findByText("Não foi possível buscar. Tente de novo.")).toBeTruthy();
    await typeOnly("bian");
    expect(screen.queryByText("Não foi possível buscar. Tente de novo.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
    expect(screen.getByLabelText("Buscando")).toBeTruthy();
    await settle();
    expect(await screen.findByText("Bianca")).toBeTruthy();
  });

  test("erro mostra a mensagem e Tentar de novo refaz a mesma busca", async () => {
    let fail = true;
    serve({
      [url("bia", "all")]: () => {
        if (fail) throw new ApiError(400, "consulta invalida");
        return Promise.resolve(result({ users: [user("bia", "Bia Lima")] }));
      },
    });
    await renderScreen(<BuscaScreen />);
    await type("bia");
    expect(await screen.findByText("Não foi possível buscar. Tente de novo.")).toBeTruthy();
    fail = false;
    await fireEvent.press(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Bia Lima")).toBeTruthy();
    expect(searchCalls()).toEqual([url("bia", "all"), url("bia", "all")]);
  });

  test("429 mostra a mensagem de limite", async () => {
    serve({ [url("bia", "all")]: new ApiError(429, "Muitas tentativas. Aguarde um instante.") });
    await renderScreen(<BuscaScreen />);
    await type("bia");
    expect(await screen.findByText("Muitas tentativas. Aguarde um instante.")).toBeTruthy();
  });

  test("resposta tardia de uma busca antiga não sobrescreve a atual", async () => {
    let releaseOld!: (v: SearchOut) => void;
    let releaseNew!: (v: SearchOut) => void;
    serve({
      [url("ab", "all")]: () => new Promise<SearchOut>((r) => (releaseOld = r)),
      [url("abc", "all")]: () => new Promise<SearchOut>((r) => (releaseNew = r)),
    });
    await renderScreen(<BuscaScreen />);
    await type("ab");
    await waitFor(() => expect(searchCalls()).toEqual([url("ab", "all")]));
    await type("abc");
    await waitFor(() => expect(searchCalls()).toEqual([url("ab", "all"), url("abc", "all")]));

    // A resposta da busca nova chega primeiro; a da antiga chega depois, fora de ordem.
    await act(async () => releaseNew(result({ users: [user("abc", "Resultado Novo")] })));
    expect(await screen.findByText("Resultado Novo")).toBeTruthy();
    await act(async () => releaseOld(result({ users: [user("ab", "Resultado Velho")] })));
    expect(screen.getByText("Resultado Novo")).toBeTruthy();
    expect(screen.queryByText("Resultado Velho")).toBeNull();
  });

  test("apagar o texto volta para a instrução e some com os resultados", async () => {
    serve({ [url("bia", "all")]: result({ users: [user("bia", "Bia Lima")] }) });
    await renderScreen(<BuscaScreen />);
    await type("bia");
    await screen.findByText("Bia Lima");
    await type("b");
    expect(screen.getByText("Digite ao menos 2 letras")).toBeTruthy();
    expect(screen.queryByText("Bia Lima")).toBeNull();
  });
});

test("os hrefs da Rede apontam para as rotas reais, com o parâmetro codificado", () => {
  expect(searchHref()).toBe("/rede/busca");
  expect(requestsHref()).toBe("/rede/pedidos");
  expect(postHref("a b")).toBe("/rede/post/a%20b");
  expect(profileHref("bia_1")).toBe("/rede/perfil/bia_1");
});
