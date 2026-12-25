import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, renderHook, screen, within } from "@testing-library/react-native";
import { cloneElement, isValidElement, type ReactElement } from "react";
import { FlatList, StyleSheet, Text, type FlatListProps } from "react-native";

import CanalScreen from "@/app/(tabs)/comunidades/[id]/canal/[channelId]";
import { ApiError, api, getAccessToken } from "@/api/client";
import { communityKeys, useReaction } from "@/api/communities";
import type { CommunityDetail, Me, MessageIn, MessageOut, ReactionCode } from "@/api/types";
import { ThemeProvider } from "@/ui/theme";

import { FakeWebSocket, installFakeWebSocket } from "../__mocks__/fakeWebSocket";
import { renderScreen } from "./helpers/render";

const mockRouter = { replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
jest.mock("expo-router", () => {
  const React = require("react");
  return {
    useRouter: () => mockRouter,
    useLocalSearchParams: () => ({ id: "k1", channelId: "c1" }),
    useFocusEffect: (effect: () => void | (() => void)) => React.useEffect(effect, [effect]),
  };
});
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => ({
  ...jest.requireActual("@/api/client"),
  api: jest.fn(),
  getAccessToken: jest.fn(),
  renewAccessToken: jest.fn(),
}));

const apiMock = api as jest.Mock;
const SCRIPT = "<script>alert(1)</script>";
const LOST = new ApiError(0, "Sem conexão com o servidor", true);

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
const community = (over: Partial<CommunityDetail> = {}): CommunityDetail => ({
  id: "k1",
  name: "ENEM 2027",
  description: null,
  category: "enem",
  visibility: "public",
  join_policy: "open",
  image_file_id: null,
  member_count: 12,
  my_role: "member",
  my_status: "active",
  channels: [{ id: "c1", name: "geral", topic: null, visibility: "public" }],
  ...over,
});

const BIA = { id: "u2", username: "bia", display_name: "Bia Lima", avatar_file_id: null };
const ANA = { id: "u1", username: "ana", display_name: "Ana", avatar_file_id: null };
const at = (minute: number) => new Date(Date.UTC(2026, 11, 20, 10, minute)).toISOString();
/** `n` também é o minuto: número maior = mensagem mais nova. */
const message = (n: number, over: Partial<MessageOut> = {}): MessageOut => ({
  id: `m${n}`,
  channel_id: "c1",
  author: BIA,
  body: `msg ${n}`,
  created_at: at(n),
  attachments: [],
  reply_to: null,
  question: null,
  mentions: [],
  mentions_me: false,
  reactions: {},
  my_reactions: [],
  status: "ok",
  ...over,
});

type World = {
  me: Me | Error;
  detail: CommunityDetail | Error;
  /** Da mais nova à mais antiga. */
  messages: MessageOut[];
  pageSize: number;
  listError: Error | null;
  olderError: Error | null;
  /** `reject`: recusa sem gravar. `lose`: grava e a resposta se perde. */
  send: { reject?: Error; lose?: boolean };
  sendGate: Promise<void> | null;
  reactError: Error | null;
  reactGate: Promise<void> | null;
};
let world: World;

function react(id: string, code: ReactionCode, on: boolean) {
  const m = world.messages.find((x) => x.id === id)!;
  const mine = m.my_reactions.includes(code);
  if (mine !== on) {
    const count = (m.reactions[code] ?? 0) + (on ? 1 : -1);
    const reactions = { ...m.reactions, [code]: count };
    if (count === 0) delete reactions[code];
    const my_reactions = on ? [...m.my_reactions, code] : m.my_reactions.filter((c) => c !== code);
    world.messages = world.messages.map((x) => (x.id === id ? { ...x, reactions, my_reactions } : x));
  }
  const { reactions, my_reactions } = world.messages.find((x) => x.id === id)!;
  return { reactions, my_reactions };
}

function serve(over: Partial<World> = {}) {
  world = {
    me: me(),
    detail: community(),
    messages: [message(2), message(1)],
    pageSize: 30,
    listError: null,
    olderError: null,
    send: {},
    sendGate: null,
    reactError: null,
    reactGate: null,
    ...over,
  };
  let next = 40;
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: MessageIn }) => {
    const method = init?.method ?? "GET";
    if (path === "/me") {
      if (world.me instanceof Error) throw world.me;
      return world.me;
    }
    if (path === "/communities/k1") {
      if (world.detail instanceof Error) throw world.detail;
      return world.detail;
    }
    if (path.startsWith("/channels/c1/messages") && method === "GET") {
      const cursor = /cursor=(.+)$/.exec(path)?.[1];
      if (world.listError) throw world.listError;
      if (cursor && world.olderError) throw world.olderError;
      const from = cursor ? world.messages.findIndex((m) => m.id === cursor) + 1 : 0;
      const items = world.messages.slice(from, from + world.pageSize);
      const more = from + world.pageSize < world.messages.length;
      return { items, next_cursor: more ? items[items.length - 1].id : null };
    }
    if (path === "/channels/c1/messages" && method === "POST") {
      const { reject, lose } = world.send;
      if (reject) throw reject;
      const target = world.messages.find((m) => m.id === init?.body?.reply_to_id);
      const sent = message(next++, {
        author: ANA,
        body: init?.body?.body ?? null,
        reply_to: target ? { id: target.id, author_username: target.author.username, excerpt: target.body } : null,
      });
      world.messages = [sent, ...world.messages];
      await world.sendGate;
      if (lose) throw LOST;
      return sent;
    }
    const reaction = /^\/messages\/(.+)\/reactions\/(.+)$/.exec(path);
    if (reaction) {
      await world.reactGate;
      if (world.reactError) throw world.reactError;
      return react(reaction[1], reaction[2] as ReactionCode, method === "PUT");
    }
    throw new Error(`rota inesperada ${method} ${path}`);
  });
}

const tick = (ms = 0) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
const ws = () => FakeWebSocket.last();
const calls = (method: string, path: string) =>
  apiMock.mock.calls.filter(([p, i]) => p === path && (i?.method ?? "GET") === method);
const posts = () => calls("POST", "/channels/c1/messages");
const button = (name: string) => screen.getByRole("button", { name });
const press = async (name: string) => {
  await fireEvent.press(button(name));
  await tick();
};
const isDisabled = (name: string) => button(name).props.accessibilityState?.disabled === true;
const field = () => screen.getByLabelText("Escreva uma mensagem");
const type = (text: string) => fireEvent.changeText(field(), text);
const count = (text: string) => screen.queryAllByText(text).length;

let lastListProps: FlatListProps<{ key: string }> | undefined;
/** As chaves do que a lista mostra, da mais nova (embaixo) à mais antiga. */
const keys = () => Array.from(lastListProps!.data as ArrayLike<{ key: string }>).map((r) => r.key);

async function show(opts?: Parameters<typeof renderScreen>[1]) {
  const view = await renderScreen(<CanalScreen />, opts);
  await tick(1);
  await tick(1);
  return view;
}
async function goLive() {
  await act(async () => {
    ws().open();
    ws().message({ type: "subscribed", channel_id: "c1" });
  });
  await tick(300);
}
async function liveEvent() {
  await act(async () => ws().message({ type: "event", channel_id: "c1" }));
  await tick(300);
  await tick(1); // o TanStack avisa a tela num timer próprio
}
async function sendText(text: string) {
  await type(text);
  await press("Enviar");
}

let uninstall: () => void;
let consoleError: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers({ now: Date.UTC(2026, 11, 20, 12) });
  uninstall = installFakeWebSocket();
  apiMock.mockReset();
  (getAccessToken as jest.Mock).mockReset().mockResolvedValue("tok-1");
  Object.values(mockRouter).forEach((fn) => fn.mockClear());
  lastListProps = undefined;
  const render = FlatList.prototype.render;
  jest.spyOn(FlatList.prototype, "render").mockImplementation(function (this: FlatList<{ key: string }>) {
    lastListProps = this.props;
    return render.call(this);
  });
  // Só registra (chama o original): nenhum aviso do React passa despercebido.
  consoleError = jest.spyOn(console, "error");
});
afterEach(async () => {
  expect(consoleError.mock.calls).toEqual([]);
  jest.restoreAllMocks();
  uninstall();
  await act(async () => jest.clearAllTimers());
  jest.useRealTimers();
});

// --- a lista ---------------------------------------------------------------------------------------

describe("lista", () => {
  test("carrega a primeira página, invertida: a mais nova fica embaixo", async () => {
    serve();
    await show();
    expect(screen.getByRole("header", { name: "# geral" })).toBeTruthy();
    expect(lastListProps!.inverted).toBe(true);
    expect(keys()).toEqual(["m2", "m1"]);
    expect(screen.getByText("msg 2")).toBeTruthy();
    expect(screen.getByLabelText("Mensagens do canal")).toBeTruthy();
  });

  test("mostra nome, @usuário e hora de quem escreveu", async () => {
    serve({ messages: [message(5)] });
    await show();
    const d = new Date(at(5));
    const hhmm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    expect(screen.getByText("Bia Lima")).toBeTruthy();
    expect(screen.getByText(`@bia · ${hhmm}`)).toBeTruthy();
  });

  test("rolar carrega a página seguinte sem repetir nem pedir duas vezes", async () => {
    serve({ messages: [4, 3, 2, 1].map((n) => message(n)), pageSize: 2 });
    await show();
    expect(keys()).toEqual(["m4", "m3"]);
    await act(async () => {
      lastListProps!.onEndReached!({ distanceFromEnd: 0 });
      lastListProps!.onEndReached!({ distanceFromEnd: 0 });
    });
    await tick(1);
    expect(keys()).toEqual(["m4", "m3", "m2", "m1"]);
    expect(calls("GET", "/channels/c1/messages?cursor=m3")).toHaveLength(1);
  });

  test("uma mensagem repetida entre páginas aparece uma vez", async () => {
    serve();
    const { client } = await show();
    await act(async () => {
      client.setQueryData(communityKeys.messages("c1"), {
        pages: [
          { items: [message(3), message(2)], next_cursor: "m2" },
          { items: [message(2), message(1)], next_cursor: null },
        ],
        pageParams: [null, "m2"],
      });
    });
    await tick(1);
    expect(keys()).toEqual(["m3", "m2", "m1"]);
  });

  test("falha ao carregar as antigas mantém a lista e oferece tentar de novo", async () => {
    serve({ messages: [2, 1].map((n) => message(n)), pageSize: 1, olderError: new ApiError(500, "Erro 500") });
    await show();
    await press("Carregar mensagens anteriores");
    await tick(2000); // repete uma vez antes de desistir
    expect(screen.getByText("Não foi possível carregar. Tente de novo.")).toBeTruthy();
    expect(screen.getByText("msg 2")).toBeTruthy();
    world.olderError = null;
    await press("Tentar de novo");
    expect(screen.getByText("msg 1")).toBeTruthy();
  });

  test("canal vazio, e a primeira mensagem aparece nele", async () => {
    serve({ messages: [] });
    await show();
    expect(screen.getByText("Nenhuma mensagem ainda")).toBeTruthy();
    await sendText("primeira");
    expect(screen.queryByText("Nenhuma mensagem ainda")).toBeNull();
    expect(screen.getByText("primeira")).toBeTruthy();
  });

  test("carregando e depois erro com tentar de novo", async () => {
    serve({ listError: new ApiError(500, "Erro 500") });
    await show();
    await tick(2000); // a consulta repete uma vez antes de desistir
    expect(screen.getByText("Não foi possível carregar. Tente de novo.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enviar" })).toBeNull();
    world.listError = null;
    await press("Tentar de novo");
    expect(screen.getByText("msg 1")).toBeTruthy();
  });

  test("indicador enquanto carrega", async () => {
    apiMock.mockImplementation(() => new Promise(() => {}));
    await show();
    expect(screen.getByLabelText("Carregando canal")).toBeTruthy();
  });

  test("tema escuro renderiza o mesmo conteúdo", async () => {
    serve();
    await show({ scheme: "dark" });
    expect(screen.getByText("msg 2")).toBeTruthy();
  });
});

describe("canal não encontrado", () => {
  const notFound = new ApiError(404, "Canal nao encontrado");

  test("404 das mensagens, sem sair da tela sozinho", async () => {
    serve({ listError: notFound });
    await show();
    await tick(1000);
    expect(screen.getByText("Canal não encontrado")).toBeTruthy();
    expect(ws().closedByApp).toBe(true); // o tempo real para, senão ele sairia da tela
    expect(mockRouter.back).not.toHaveBeenCalled();
    await press("Voltar");
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
  });

  test("404 da comunidade", async () => {
    serve({ detail: notFound });
    await show();
    expect(screen.getByText("Canal não encontrado")).toBeTruthy();
  });

  test("404 vence as mensagens em cache", async () => {
    serve();
    const { client } = await show();
    expect(screen.getByText("msg 2")).toBeTruthy();
    world.listError = notFound;
    await act(async () => void client.invalidateQueries({ queryKey: communityKeys.messages("c1") }));
    await tick(1);
    expect(screen.getByText("Canal não encontrado")).toBeTruthy();
    expect(screen.queryByText("msg 2")).toBeNull();
    expect(client.getQueryData(communityKeys.messages("c1"))).toBeUndefined();
  });

  test("404 da comunidade vence o cache e apaga as mensagens", async () => {
    serve();
    const { client } = await show();
    world.detail = notFound;
    await act(async () => void client.invalidateQueries({ queryKey: communityKeys.community("k1"), exact: true }));
    await tick(1);
    expect(screen.getByText("Canal não encontrado")).toBeTruthy();
    expect(client.getQueryData(communityKeys.messages("c1"))).toBeUndefined();
  });

  test("canal que não é desta comunidade: relê o detalhe uma vez e não o mostra", async () => {
    serve({ detail: community({ channels: [] }) });
    await show();
    await tick(1);
    expect(screen.getByText("Canal não encontrado")).toBeTruthy();
    expect(calls("GET", "/communities/k1")).toHaveLength(2);
  });

  test("canal novo com a releitura do detalhe falhando: oferece tentar de novo, não diz que não existe", async () => {
    serve({ detail: LOST });
    const { client } = await renderScreen(<Text>nada</Text>);
    client.setQueryData(communityKeys.community("k1"), community({ channels: [] }));
    await screen.rerender(
      <QueryClientProvider client={client}>
        <ThemeProvider scheme="light">
          <CanalScreen />
        </ThemeProvider>
      </QueryClientProvider>,
    );
    await tick(1);
    await tick(2000); // a leitura é repetida uma vez antes de falhar
    await tick(1);
    expect(screen.queryByText("Canal não encontrado")).toBeNull();

    // Ainda sem rede: tentar de novo falha e continua sem negar o canal.
    await press("Tentar de novo");
    await tick(2000);
    await tick(1);
    expect(screen.queryByText("Canal não encontrado")).toBeNull();

    world.detail = community();
    await press("Tentar de novo");
    await tick(1);
    await tick(1);
    expect(screen.getByRole("header", { name: "# geral" })).toBeTruthy();
  });

  test("depois de uma releitura que falhou, a que dá certo sem o canal diz que ele não existe", async () => {
    serve({ detail: community({ channels: [] }) });
    let failures = 2; // a segunda leitura (a conferência) e a repetição dela
    const answer = apiMock.getMockImplementation()!;
    let reads = 0;
    apiMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path === "/communities/k1" && (reads += 1) > 1 && failures-- > 0) throw LOST;
      return answer(path, init);
    });
    await show();
    await tick(2000);
    await tick(1);
    expect(screen.queryByText("Canal não encontrado")).toBeNull();
    await press("Tentar de novo");
    await tick(1);
    expect(screen.getByText("Canal não encontrado")).toBeTruthy();
  });
});

// --- a mensagem ------------------------------------------------------------------------------------

describe("mensagem", () => {
  test("<script> é texto", async () => {
    serve({ messages: [message(1, { body: SCRIPT })] });
    await show();
    expect(screen.getByText(SCRIPT)).toBeTruthy();
  });

  test("resposta mostra a citação; indisponível mostra o texto certo", async () => {
    serve({
      messages: [
        message(3, { reply_to: { unavailable: true } }),
        message(2, { reply_to: { id: "m1", author_username: "caio", excerpt: "qual a fórmula?" } }),
      ],
    });
    await show();
    expect(screen.getByText("Em resposta a @caio")).toBeTruthy();
    expect(screen.getByText("qual a fórmula?")).toBeTruthy();
    expect(screen.getByText("mensagem original indisponível")).toBeTruthy();
  });

  test("mentions_me destaca com texto", async () => {
    serve({ messages: [message(2, { mentions_me: true }), message(1)] });
    await show();
    expect(count("Mencionou você")).toBe(1);
  });

  test("o autor vê Em análise", async () => {
    serve({ messages: [message(1, { author: ANA, status: "em_analise" })] });
    await show();
    expect(screen.getByText("Em análise")).toBeTruthy();
  });

  test("mensagem só com anexo ou questão mostra o arquivo e o enunciado", async () => {
    serve({
      messages: [
        message(2, { body: null, question: { id: "q1", statement: "2+2?", subject_name: "Matemática" } }),
        message(1, { body: null, attachments: [{ file_id: "f1", mime: "application/pdf", position: 0 }] }),
      ],
    });
    await show();
    expect(button("Abrir PDF")).toBeTruthy();
    expect(screen.getByText("2+2?")).toBeTruthy();
  });
});

// --- enviar ----------------------------------------------------------------------------------------

describe("enviar", () => {
  /** Uma promessa que o teste resolve. */
  function gate() {
    let open!: () => void;
    const promise = new Promise<void>((r) => (open = r));
    return { promise, open };
  }

  test("chama POST com o texto aparado, limpa o campo e mostra enviando até a resposta", async () => {
    const g = gate();
    serve({ sendGate: g.promise });
    await show();
    await sendText("  olá  ");
    expect(posts()).toHaveLength(1);
    expect(posts()[0][1].body).toEqual({ body: "olá" });
    expect(field().props.value).toBe("");
    expect(screen.getByText("Enviando…")).toBeTruthy();
    expect(count("olá")).toBe(1);

    await act(async () => g.open());
    await tick(1);
    expect(screen.queryByText("Enviando…")).toBeNull();
    expect(count("olá")).toBe(1);
    expect(keys()).toEqual(["m40", "m2", "m1"]);
  });

  test("vazio, só espaços ou acima de 2000 não envia; o contador acompanha", async () => {
    serve();
    await show();
    expect(isDisabled("Enviar")).toBe(true);
    await type("   ");
    expect(isDisabled("Enviar")).toBe(true);
    await type("a".repeat(2000));
    expect(screen.getByText("2000/2000")).toBeTruthy();
    expect(isDisabled("Enviar")).toBe(false);
    await type("a".repeat(2001));
    expect(screen.getByText("2001/2000 (acima do limite)")).toBeTruthy();
    expect(isDisabled("Enviar")).toBe(true);
    // Como a API, conta caracteres e não unidades UTF-16.
    await type("😀".repeat(2000));
    expect(isDisabled("Enviar")).toBe(false);
  });

  test("dois toques no mesmo instante enviam uma vez", async () => {
    serve();
    await show();
    await type("oi");
    const { onClick } = button("Enviar").props;
    const touch = { stopPropagation() {}, preventDefault() {}, nativeEvent: {} };
    await act(async () => {
      onClick(touch);
      onClick(touch); // antes de a tela redesenhar com o botão desabilitado
    });
    await tick(1);
    expect(posts()).toHaveLength(1);
    expect(count("oi")).toBe(1);
  });

  test("evento do WebSocket mostra a mensagem nova de outra pessoa", async () => {
    serve();
    await show();
    await goLive();
    world.messages = [message(3), ...world.messages];
    await liveEvent();
    expect(keys()).toEqual(["m3", "m2", "m1"]);
  });

  test("evento antes da resposta do POST não duplica nem some com a otimista", async () => {
    const g = gate();
    serve({ sendGate: g.promise });
    await show();
    await goLive();
    await sendText("olá");
    expect(count("olá")).toBe(1);
    await liveEvent(); // a primeira página já traz a mensagem gravada
    expect(count("olá")).toBe(1);
    await act(async () => g.open());
    await tick(1);
    expect(count("olá")).toBe(1);
    await liveEvent();
    expect(keys()).toEqual(["m40", "m2", "m1"]);
  });

  test("evento de outra pessoa durante o envio não tira a otimista", async () => {
    const g = gate();
    serve();
    await show();
    await goLive();
    const send = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path, init) => {
      if (init?.method === "POST") await g.promise; // ainda não gravada
      return send(path, init);
    });
    await sendText("olá");
    world.messages = [message(3), ...world.messages];
    await liveEvent();
    expect(screen.getByText("msg 3")).toBeTruthy();
    expect(count("olá")).toBe(1);
    expect(screen.getByText("Enviando…")).toBeTruthy();
    await act(async () => g.open());
    await tick(1);
    expect(count("olá")).toBe(1);
  });

  test("releitura pedida antes do envio e respondida depois não apaga a mensagem enviada", async () => {
    serve();
    await show();
    await goLive();
    const real = apiMock.getMockImplementation()!;
    const old = { items: world.messages, next_cursor: null };
    const g = gate();
    apiMock.mockImplementation(async (path, init) => {
      if (path === "/channels/c1/messages" && !init?.method) {
        await g.promise;
        return old;
      }
      return real(path, init);
    });
    await liveEvent();
    await sendText("olá");
    await act(async () => g.open());
    await tick(1);
    expect(keys()).toEqual(["m40", "m2", "m1"]);
  });

  test("mesmo texto de uma mensagem minha antiga não conta como entregue", async () => {
    const g = gate();
    serve({ messages: [message(2, { author: ANA, body: "ok" })], sendGate: g.promise });
    await show();
    await sendText("ok");
    expect(count("ok")).toBe(2);
    await act(async () => g.open());
    await tick(1);
    expect(count("ok")).toBe(2);
  });

  test("falha preserva o texto e Tentar de novo envia a mesma entrada", async () => {
    serve({ send: { reject: new ApiError(429, "Limite de 500 mensagens em 24 horas. Tente mais tarde.") } });
    await show();
    await sendText("olá");
    expect(screen.getByText("Não enviada")).toBeTruthy();
    expect(screen.getByText("Limite de 500 mensagens em 24 horas. Tente mais tarde.")).toBeTruthy();
    expect(count("olá")).toBe(1);
    world.send = {};
    await press("Tentar de novo");
    expect(posts()).toHaveLength(2);
    expect(count("olá")).toBe(1);
    expect(screen.queryByText("Não enviada")).toBeNull();
  });

  test("resposta perdida de um envio que deu certo: tentar de novo não envia outra vez", async () => {
    serve({ send: { lose: true } });
    await show();
    await sendText("olá");
    expect(screen.getByText("Não enviada")).toBeTruthy();
    await press("Tentar de novo"); // relê antes: ela já está lá
    expect(posts()).toHaveLength(1);
    expect(keys()).toEqual(["m40", "m2", "m1"]);
    expect(screen.queryByText("Não enviada")).toBeNull();
  });

  test("resposta perdida e o evento mostra que chegou: some o aviso de falha", async () => {
    serve({ send: { lose: true } });
    await show();
    await goLive();
    await sendText("olá");
    await liveEvent();
    expect(screen.queryByText("Não enviada")).toBeNull();
    expect(count("olá")).toBe(1);
  });

  test("sem rede para conferir, tentar de novo não arrisca um segundo envio", async () => {
    serve({ send: { lose: true } });
    await show();
    await sendText("olá");
    world.listError = LOST;
    await press("Tentar de novo");
    expect(posts()).toHaveLength(1);
    expect(screen.getByText("Não enviada")).toBeTruthy();
  });

  test("Editar devolve o texto ao campo e tira a mensagem não enviada", async () => {
    serve({ send: { reject: new ApiError(422, "Erro 422") } });
    await show();
    await sendText("olá");
    await press("Editar");
    expect(field().props.value).toBe("olá");
    expect(screen.queryByText("Não enviada")).toBeNull();
  });

  test("403 relê a comunidade: o campo passa a mostrar o motivo", async () => {
    serve();
    await show();
    world.send = { reject: new ApiError(403, "Entre na comunidade para enviar mensagens neste canal") };
    world.detail = community({ my_role: null, my_status: null });
    await sendText("olá");
    await tick(1);
    expect(screen.getByText(/^Entre na comunidade para enviar mensagens e reagir/)).toBeTruthy();
    expect(screen.getByText("Não enviada")).toBeTruthy();
    expect(isDisabled("Tentar de novo")).toBe(true);
  });

  test("sair da tela durante o envio não quebra nada", async () => {
    const g = gate();
    serve({ sendGate: g.promise });
    const { unmount } = await show();
    await sendText("olá");
    await act(async () => unmount());
    await act(async () => g.open());
    await tick(60_000);
    expect(ws().closedByApp).toBe(true);
  });
});

describe("responder", () => {
  test("mostra a faixa, envia reply_to_id e a mensagem traz a citação", async () => {
    serve({ messages: [message(1)] });
    await show();
    await press("Responder a Bia Lima: msg 1");
    expect(screen.getByText("Respondendo a Bia Lima")).toBeTruthy();
    await sendText("porque sim");
    expect(posts()[0][1].body).toEqual({ body: "porque sim", reply_to_id: "m1" });
    expect(screen.queryByText("Respondendo a Bia Lima")).toBeNull();
    expect(screen.getByText("Em resposta a @bia")).toBeTruthy();
    expect(count("porque sim")).toBe(1);
  });

  test("cancelar a resposta envia sem reply_to_id", async () => {
    serve({ messages: [message(1)] });
    await show();
    await press("Responder a Bia Lima: msg 1");
    await press("Cancelar resposta");
    await sendText("oi");
    expect(posts()[0][1].body).toEqual({ body: "oi" });
  });
});

// --- reações ---------------------------------------------------------------------------------------

describe("reações", () => {
  test("os seis códigos têm rótulo; tocar alterna a minha", async () => {
    serve({ messages: [message(1, { reactions: { like: 2 } })] });
    await show();
    for (const name of ["Curtir, 2", "Amei", "Engraçado", "Comemorar", "Fiquei pensando", "Entendi"]) {
      expect(button(name)).toBeTruthy();
    }
    await press("Curtir, 2");
    expect(calls("PUT", "/messages/m1/reactions/like")).toHaveLength(1);
    expect(button("Curtir, 3").props.accessibilityState.selected).toBe(true);
    await press("Curtir, 3");
    expect(calls("DELETE", "/messages/m1/reactions/like")).toHaveLength(1);
    expect(button("Curtir, 2").props.accessibilityState.selected).toBe(false);
  });

  test("muda na hora e volta se falhar, com o motivo", async () => {
    let open!: () => void;
    serve({
      messages: [message(1)],
      reactGate: new Promise<void>((r) => (open = r)),
      reactError: new ApiError(500, "Erro 500"),
    });
    await show();
    await press("Amei");
    expect(button("Amei, 1").props.accessibilityState.selected).toBe(true);
    await act(async () => open());
    await tick(1);
    expect(button("Amei").props.accessibilityState.selected).toBe(false);
    expect(screen.getByText("Não foi possível concluir. Tente de novo.")).toBeTruthy();
  });

  test("toques rápidos na mesma reação vão em ordem e terminam no último estado", async () => {
    let open!: () => void;
    serve({ messages: [message(1)], reactGate: new Promise<void>((r) => (open = r)) });
    await show();
    await press("Amei");
    await press("Amei, 1");
    await press("Curtir");
    // Uma por vez: fora de ordem, o servidor poderia terminar no estado errado.
    expect(apiMock.mock.calls.filter(([p]) => String(p).includes("/reactions/"))).toHaveLength(1);
    await act(async () => open());
    await tick(1);
    expect(button("Amei").props.accessibilityState.selected).toBe(false);
    expect(button("Curtir, 1").props.accessibilityState.selected).toBe(true);
    expect(world.messages[0].my_reactions).toEqual(["like"]);
  });
});

describe("reações: o estado confirmado pelo servidor vale no fim", () => {
  const FAIL = new ApiError(500, "Erro 500");
  const selected = (name: string) => button(name).props.accessibilityState.selected;
  const isReaction = (path: string) => path.includes("/reactions/");
  const reactionMethods = () =>
    apiMock.mock.calls.filter(([p]) => isReaction(p)).map(([, i]) => i.method);

  /** Segura as chamadas que casam até `open()`; `after` decide o que cada uma faz depois. */
  function hold(matches: (path: string, method: string) => boolean, after: (n: number) => Error | null = () => null) {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const real = apiMock.getMockImplementation()!;
    let n = 0;
    apiMock.mockImplementation(async (path, init) => {
      if (!matches(path, init?.method ?? "GET")) return real(path, init);
      const error = after(n++);
      await gate;
      if (error) throw error;
      return real(path, init);
    });
    return async () => {
      await act(async () => open());
      await tick(1);
      await tick(1);
    };
  }

  test("liga e desliga, e as duas falham: volta ao que o servidor tem", async () => {
    serve({ messages: [message(1)] });
    await show();
    const open = hold(isReaction, () => FAIL);
    await press("Curtir");
    await press("Curtir, 1");
    await open();
    expect(reactionMethods()).toEqual(["PUT", "DELETE"]);
    expect(selected("Curtir")).toBe(false);
  });

  test("dois pedidos para ligar, o primeiro vale e o segundo falha: continua ligada", async () => {
    serve({ messages: [message(1)] });
    const view = await show();
    const open = hold(isReaction, (n) => (n === 1 ? FAIL : null));
    const { result } = await renderHook(() => useReaction("c1", "m1"), {
      wrapper: ({ children }) => <QueryClientProvider client={view.client}>{children}</QueryClientProvider>,
    });
    await act(async () => {
      result.current.mutate({ code: "like", on: true });
      result.current.mutate({ code: "like", on: true });
    });
    await open();
    expect(reactionMethods()).toEqual(["PUT", "PUT"]);
    expect(world.messages[0].my_reactions).toEqual(["like"]);
    // `screen` agora é a árvore do `renderHook`: consulta a da tela.
    expect(view.getByRole("button", { name: "Curtir, 1" }).props.accessibilityState.selected).toBe(true);
  });

  test("dois toques no mesmo instante ligam e desligam, sem repetir o pedido", async () => {
    serve({ messages: [message(1)] });
    await show();
    const { onClick } = button("Curtir").props;
    const touch = { stopPropagation() {}, preventDefault() {}, nativeEvent: {} };
    await act(async () => {
      onClick(touch);
      onClick(touch);
    });
    await tick(1);
    expect(reactionMethods()).toEqual(["PUT", "DELETE"]);
    expect(selected("Curtir")).toBe(false);
  });

  test.each([
    ["confirmada", null, true],
    ["recusada", FAIL, false],
  ])("reação %s durante a carga das antigas não se perde quando a carga termina", async (_name, error, on) => {
    serve({ messages: [message(2), message(1)], pageSize: 1, reactError: error });
    await show();
    const open = hold((path) => path.includes("cursor="));
    await press("Carregar mensagens anteriores");
    await press("Curtir");
    await tick(1);
    expect(reactionMethods()).toEqual(["PUT"]);
    await open();
    expect(keys()).toEqual(["m2", "m1"]);
    expect(screen.queryAllByRole("button", { name: "Curtir, 1" })).toHaveLength(on ? 1 : 0);
  });

  test.each([
    ["dá certo", null, "Curtir, 6", true],
    ["falha", FAIL, "Curtir, 5", false],
  ])("releitura com a reação em voo não a apaga; depois ela %s", async (_name, error, label, on) => {
    serve({ messages: [message(1)] });
    await show();
    await goLive();
    const open = hold(isReaction, () => error);
    await press("Curtir");
    world.messages = [message(1, { reactions: { like: 5 } })]; // outras pessoas reagiram
    await liveEvent();
    expect(selected("Curtir, 6")).toBe(true);
    await open();
    expect(selected(label)).toBe(on);
  });

  test("releitura pedida antes da reação e respondida depois não a apaga", async () => {
    serve({ messages: [message(1)] });
    await show();
    await goLive();
    const old = { items: world.messages, next_cursor: null };
    const real = apiMock.getMockImplementation()!;
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    apiMock.mockImplementation(async (path, init) => {
      if (path !== "/channels/c1/messages") return real(path, init);
      await gate;
      return old;
    });
    await liveEvent();
    await press("Curtir");
    await act(async () => open());
    await tick(1);
    expect(selected("Curtir, 1")).toBe(true);
  });
});

// --- quem só lê ------------------------------------------------------------------------------------

describe("quem só lê", () => {
  test.each([
    ["prévia", community({ my_role: null, my_status: null }), me(), /^Entre na comunidade para enviar mensagens e reagir/],
    ["pedido pendente", community({ my_role: null, my_status: "pending" }), me(), /^Seu pedido de entrada ainda não foi aceito/],
    ["membro de pública sem nome de usuário", community(), me({ username: null }), /^Escolha um nome de usuário no perfil/],
  ] as const)("%s: composer desabilitado com o motivo", async (_name, detail, who, reason) => {
    serve({ detail, me: who, messages: [message(1, { reactions: { like: 1, heart: 1 }, my_reactions: ["heart"] })] });
    await show();
    expect(screen.getByText(reason)).toBeTruthy();
    expect(isDisabled("Enviar")).toBe(true);
    expect(field().props.editable).toBe(false);
    expect(screen.queryByRole("button", { name: /^Responder/ })).toBeNull();
    expect(isDisabled("Curtir, 1")).toBe(true);
    expect(button("Curtir, 1").props.accessibilityHint).toMatch(reason);
    // Desfazer a própria reação só exige ler.
    expect(isDisabled("Amei, 1")).toBe(false);
    await press("Amei, 1");
    expect(calls("DELETE", "/messages/m1/reactions/heart")).toHaveLength(1);
  });

  test("membro de privada sem nome de usuário escreve", async () => {
    serve({ detail: community({ visibility: "private", join_policy: "invite" }), me: me({ username: null }) });
    await show();
    await sendText("oi");
    expect(posts()).toHaveLength(1);
  });

  test("sem o perfil não há campo de envio, e dá para tentar de novo", async () => {
    serve({ me: new ApiError(500, "Erro 500") });
    await show();
    expect(screen.queryByRole("button", { name: "Enviar" })).toBeNull();
    world.me = me();
    await press("Tentar de novo");
    expect(button("Enviar")).toBeTruthy();
  });
});

// --- tempo real ------------------------------------------------------------------------------------

describe("tempo real", () => {
  test("rótulo do estado: conectando, ao vivo e polling quando o WebSocket cai", async () => {
    serve();
    await show();
    expect(screen.getByText("Reconectando…")).toBeTruthy();
    await goLive();
    expect(screen.getByText("Ao vivo")).toBeTruthy();
    await act(async () => ws().serverClose(4400));
    expect(screen.getByText("Atualizando a cada 10 s")).toBeTruthy();
    world.messages = [message(3), ...world.messages];
    await tick(10_000);
    await tick(1);
    expect(screen.getByText("msg 3")).toBeTruthy();
  });

  test("revoked sai do canal", async () => {
    serve();
    await show();
    await goLive();
    await act(async () => ws().message({ type: "revoked", channel_id: "c1" }));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
  });
});

// --- avisos do React na web ------------------------------------------------------------------------

/** O react-native-web clona estes elementos com `onLayout` e `style`: um Fragment acusa um aviso. */
async function renderLikeWeb() {
  const { ListEmptyComponent, ListHeaderComponent, ListFooterComponent } = lastListProps!;
  for (const part of [ListEmptyComponent, ListHeaderComponent, ListFooterComponent]) {
    if (!isValidElement(part)) continue;
    const element = part as ReactElement<{ style?: object }>;
    const view = await renderScreen(
      cloneElement(element, {
        onLayout: () => {},
        style: StyleSheet.compose(undefined, element.props.style),
      } as object),
    );
    await act(async () => view.unmount());
  }
}

test("nenhuma parte da lista é um Fragment com onLayout", async () => {
  serve({ messages: [2, 1].map((n) => message(n)), pageSize: 1 });
  await show();
  expect(within(screen.getByLabelText("Mensagens do canal")).getByText("msg 2")).toBeTruthy();
  expect(isValidElement(lastListProps!.ListFooterComponent)).toBe(true);
  await renderLikeWeb(); // o afterEach confere que o console.error ficou vazio
});
