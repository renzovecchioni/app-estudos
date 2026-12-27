import { QueryClient, QueryClientProvider, type InfiniteData } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { AppState } from "react-native";

import { ApiError, api, getAccessToken, renewAccessToken } from "@/api/client";
import { communityKeys, useMessages } from "@/api/communities";
import { useChannelLive } from "@/api/realtime";
import type { MessageOut, MessagePage } from "@/api/types";

import { FakeWebSocket, installFakeWebSocket } from "../__mocks__/fakeWebSocket";

const mockRouter = { back: jest.fn(), replace: jest.fn(), push: jest.fn(), canGoBack: jest.fn() };
let mockSetFocused: (focused: boolean) => void = () => {};
jest.mock("expo-router", () => {
  const React = require("react");
  return {
    useRouter: () => mockRouter,
    // Como o real: roda com a tela em foco e limpa ao perder o foco ou desmontar.
    useFocusEffect: (effect: () => void | (() => void)) => {
      const [focused, setFocused] = React.useState(true);
      mockSetFocused = setFocused;
      React.useEffect(() => (focused ? effect() : undefined), [effect, focused]);
    },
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
const tokenMock = getAccessToken as jest.Mock;
const renewMock = renewAccessToken as jest.Mock;

const message = (id: string, over: Partial<MessageOut> = {}): MessageOut => ({
  id,
  channel_id: "c1",
  author: { id: "u1", username: "ana", display_name: "Ana", avatar_file_id: null },
  body: `msg ${id}`,
  created_at: "2026-12-24T10:00:00Z",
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
const page = (ids: string[], next_cursor: string | null = null): MessagePage => ({
  items: ids.map((id) => message(id)),
  next_cursor,
});

const clients: QueryClient[] = [];
let uninstall: () => void;
let consoleError: jest.SpyInstance;
// O sistema visto pelo app: `AppState` e, na web, os eventos `online` e `offline` da janela.
let appState: Set<(state: string) => void>;
let network: Record<string, Set<() => void>>;
const target = globalThis as unknown as Record<string, unknown>;
const realTarget = { add: target.addEventListener, remove: target.removeEventListener };

beforeEach(() => {
  appState = new Set();
  jest.spyOn(AppState, "addEventListener").mockImplementation(((_: string, listener: (s: string) => void) => {
    appState.add(listener);
    return { remove: () => void appState.delete(listener) };
  }) as never);
  network = { online: new Set(), offline: new Set() };
  target.addEventListener = (name: string, listener: () => void) => void network[name]?.add(listener);
  target.removeEventListener = (name: string, listener: () => void) => void network[name]?.delete(listener);
  jest.useFakeTimers();
  process.env.EXPO_PUBLIC_API_URL = "http://api.test";
  uninstall = installFakeWebSocket();
  consoleError = jest.spyOn(console, "error");
  apiMock.mockReset().mockResolvedValue(page(["m1"]));
  tokenMock.mockReset().mockResolvedValue("tok-1");
  renewMock.mockReset().mockResolvedValue("tok-2");
  Object.values(mockRouter).forEach((f) => f.mockReset());
  mockRouter.canGoBack.mockReturnValue(true);
});
afterEach(() => {
  expect(consoleError).not.toHaveBeenCalled();
  consoleError.mockRestore();
  (AppState.addEventListener as jest.Mock).mockRestore();
  target.addEventListener = realTarget.add;
  target.removeEventListener = realTarget.remove;
  clients.splice(0).forEach((c) => c.clear());
  uninstall();
  jest.useRealTimers();
});

const tick = (ms = 0) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
const reads = () => apiMock.mock.calls.filter(([p]) => String(p) === "/channels/c1/messages").length;
const ws = () => FakeWebSocket.last();
const sockets = () => FakeWebSocket.instances.length;

async function setup<T>(hook: () => T) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  clients.push(client);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const view = await renderHook(hook, { wrapper });
  await tick();
  return { client, ...view };
}
const mount = () => setup(() => useChannelLive("c1"));

/** O servidor aceita e confirma a assinatura; a releitura que segue já terminou. */
async function goLive() {
  await act(async () => {
    ws().open();
    ws().message({ type: "subscribed", channel_id: "c1" });
  });
  await tick(300);
}
const event = () => ws().message({ type: "event", channel_id: "c1" });
const drop = (code: number) => act(async () => ws().serverClose(code));

// --- protocolo -------------------------------------------------------------------------------

test("envia auth antes de tudo, assina o canal e nunca põe o token na URL", async () => {
  const { result } = await mount();
  expect(sockets()).toBe(1);
  expect(ws().url).toBe("ws://api.test/ws");
  expect(ws().url).not.toContain("tok-1");
  expect(ws().protocols).toBeUndefined();
  expect(ws().sent).toEqual([]); // nada antes de abrir
  expect(result.current.status).toBe("reconnecting");

  await goLive();
  expect(ws().sent).toEqual([
    { type: "auth", token: "tok-1" },
    { type: "subscribe", channel_id: "c1" },
  ]);
  expect(result.current.status).toBe("live");
});

test("https vira wss", async () => {
  process.env.EXPO_PUBLIC_API_URL = "https://api.test";
  await mount();
  expect(ws().url).toBe("wss://api.test/ws");
});

test("relê depois de assinar: o que chegou antes da assinatura não gera evento", async () => {
  await mount();
  expect(reads()).toBe(0);
  await goLive();
  expect(reads()).toBe(1);
});

test("5 eventos em 300 ms releem a primeira página uma vez só", async () => {
  await mount();
  await goLive();
  apiMock.mockClear();
  for (let i = 0; i < 5; i += 1) {
    await act(async () => event());
    await tick(50);
  }
  expect(reads()).toBe(0);
  await tick(300);
  expect(reads()).toBe(1);
  await tick(5000);
  expect(reads()).toBe(1);
});

test("eventos sem parar não adiam a releitura para sempre", async () => {
  await mount();
  await goLive();
  apiMock.mockClear();
  for (let i = 0; i < 10; i += 1) {
    await act(async () => event());
    await tick(200);
  }
  expect(reads()).toBeGreaterThanOrEqual(4);
});

test("evento durante uma releitura lenta gera outra, sem duas ao mesmo tempo", async () => {
  await mount();
  await goLive();
  apiMock.mockClear();
  let finish!: (p: MessagePage) => void;
  apiMock.mockReturnValueOnce(new Promise((r) => (finish = r)));
  await act(async () => event());
  await tick(300);
  await act(async () => event());
  await tick(300);
  expect(reads()).toBe(1);
  await act(async () => finish(page(["m1"])));
  await tick();
  expect(reads()).toBe(2);
});

test("quadro malformado ou desconhecido é ignorado", async () => {
  const { result } = await mount();
  await goLive();
  await act(async () => {
    ws().message("{nao é json");
    ws().message("null");
    ws().message({ type: "novidade" });
  });
  await tick(300);
  expect(reads()).toBe(1);
  expect(result.current.status).toBe("live");
});

test("releitura que falha com o canal ao vivo é tentada de novo", async () => {
  await mount();
  await goLive();
  apiMock.mockClear().mockRejectedValueOnce(new ApiError(500, "Erro 500"));
  await act(async () => event());
  await tick(300);
  expect(reads()).toBe(1);
  await tick(10_000);
  expect(reads()).toBe(2);
});

// --- perda de acesso ---------------------------------------------------------------------------

test("revoked invalida só a comunidade do canal, apaga as mensagens e sai do canal", async () => {
  const { client } = await mount();
  await goLive();
  const channel = { id: "c1", name: "Geral", topic: null, visibility: "private" };
  client.setQueryData(communityKeys.community("k1"), { id: "k1", channels: [channel] });
  client.setQueryData(communityKeys.channels("k1"), [channel]);
  client.setQueryData(communityKeys.community("k2"), { id: "k2", channels: [] });
  client.setQueryData(communityKeys.invitations, []);

  await act(async () => ws().message({ type: "revoked", channel_id: "c1" }));
  expect(client.getQueryState(communityKeys.community("k1"))!.isInvalidated).toBe(true);
  expect(client.getQueryState(communityKeys.channels("k1"))!.isInvalidated).toBe(true);
  expect(client.getQueryState(communityKeys.community("k2"))!.isInvalidated).toBe(false);
  expect(client.getQueryState(communityKeys.invitations)!.isInvalidated).toBe(false);
  expect(client.getQueryData(communityKeys.messages("c1"))).toBeUndefined();
  expect(mockRouter.back).toHaveBeenCalledTimes(1);
  expect(ws().closedByApp).toBe(true);
  await tick(60_000);
  expect(sockets()).toBe(1);
  expect(reads()).toBe(1);
});

test("revoked sem histórico de navegação vai para a aba Comunidades", async () => {
  mockRouter.canGoBack.mockReturnValue(false);
  await mount();
  await goLive();
  await act(async () => ws().message({ type: "revoked", channel_id: "c1" }));
  expect(mockRouter.replace).toHaveBeenCalledWith("/comunidades");
});

test("404 na releitura também tira do canal", async () => {
  await mount();
  await goLive();
  apiMock.mockRejectedValue(new ApiError(404, "Canal nao encontrado"));
  await act(async () => event());
  await tick(300);
  expect(mockRouter.back).toHaveBeenCalledTimes(1);
});

test("assinatura recusada: a API decide, sem insistir no WebSocket", async () => {
  const { result } = await mount();
  await act(async () => {
    ws().open();
    ws().message({ type: "error", code: "too_many" });
  });
  await tick();
  expect(result.current.status).toBe("polling");
  expect(ws().closedByApp).toBe(true);
  expect(mockRouter.back).not.toHaveBeenCalled(); // a API ainda deixa ler
  await tick(60_000);
  expect(sockets()).toBe(1);
});

// --- quedas --------------------------------------------------------------------------------------

test("queda reconecta com espera 1, 2, 4... até 30 s e relê ao voltar", async () => {
  const { result } = await mount();
  await goLive();
  await drop(1012);
  expect(result.current.status).toBe("reconnecting");

  let n = 1;
  for (const wait of [1, 2, 4, 8, 16, 30, 30]) {
    await tick(wait * 1000 - 1);
    expect(sockets()).toBe(n);
    await tick(1);
    n += 1;
    expect(sockets()).toBe(n);
    await drop(1006);
    expect(result.current.status).toBe("polling"); // não conectou: relê por tempo e segue tentando
  }

  await tick(30_000);
  apiMock.mockClear();
  await goLive();
  expect(result.current.status).toBe("live");
  expect(reads()).toBe(1);

  // Ao vivo o polling para e a espera volta ao começo.
  await tick(20_000);
  expect(reads()).toBe(1);
  await drop(1001);
  await tick(1000);
  expect(sockets()).toBe(n + 2);
});

test("4401 renova o token usado e reconecta na hora com o novo", async () => {
  const { result } = await mount();
  await goLive();
  tokenMock.mockResolvedValue("tok-2");
  await drop(4401);
  await tick();
  expect(renewMock).toHaveBeenCalledTimes(1);
  expect(renewMock).toHaveBeenCalledWith("tok-1");
  expect(sockets()).toBe(2);
  await goLive();
  expect(ws().sent[0]).toEqual({ type: "auth", token: "tok-2" });
  expect(result.current.status).toBe("live");
});

test("4401 repetido não vira laço: a segunda vez espera", async () => {
  await mount();
  await drop(4401);
  await tick();
  expect(sockets()).toBe(2);
  await drop(4401);
  await tick(999);
  expect(sockets()).toBe(2);
  await tick(1);
  expect(sockets()).toBe(3);
});

test("4401 com a renovação fora do ar tenta de novo depois", async () => {
  renewMock.mockRejectedValueOnce(new ApiError(0, "Sem conexão", true));
  await mount();
  await drop(4401);
  await tick(999);
  expect(sockets()).toBe(1);
  await tick(1);
  expect(sockets()).toBe(2);
});

test("4401 com a sessão encerrada para de tentar", async () => {
  renewMock.mockResolvedValue(null);
  await mount();
  await drop(4401);
  await tick(60_000);
  expect(sockets()).toBe(1);
  expect(reads()).toBe(0);
});

test("4400 não entra em laço: fica no polling e não reconecta", async () => {
  const { result } = await mount();
  await goLive();
  apiMock.mockClear();
  await drop(4400);
  expect(result.current.status).toBe("polling");
  await tick(60_000);
  expect(sockets()).toBe(1);
  expect(reads()).toBe(6);
});

test("conexão que nunca responde conta como falha em 10 s", async () => {
  const { result } = await mount();
  await tick(10_000);
  expect(ws().closedByApp).toBe(true);
  expect(result.current.status).toBe("polling");
  await tick(1000);
  expect(sockets()).toBe(2);
});

// --- conexão meio aberta: o fechamento nunca chega ---------------------------------------------------

const foreground = () => act(async () => appState.forEach((listener) => listener("active")));
const goes = (name: "online" | "offline") => act(async () => network[name].forEach((listener) => listener()));
const LOST = new ApiError(0, "Sem conexão com o servidor", true);

test("ao vivo e em silêncio, confere a primeira página a cada 45 s e continua ao vivo", async () => {
  const { result } = await mount();
  await goLive();
  apiMock.mockClear();
  await tick(44_000);
  expect(reads()).toBe(0);
  await tick(1000);
  expect(reads()).toBe(1);
  await tick(45_000);
  expect(reads()).toBe(2);
  expect(sockets()).toBe(1);
  expect(result.current.status).toBe("live");
});

test("socket mudo com a rede caída deixa de estar ao vivo, vira polling e segue tentando", async () => {
  const { result } = await mount();
  await goLive();
  const dead = ws();
  apiMock.mockRejectedValue(LOST);
  await tick(45_000);
  expect(result.current.status).toBe("reconnecting");
  expect(dead.closedByApp).toBe(true);
  await tick(1000);
  expect(sockets()).toBe(2);
  await tick(10_000); // a nova conexão também não responde
  expect(result.current.status).toBe("polling");
  apiMock.mockReset().mockResolvedValue(page(["m1"]));
  await tick(10_000);
  expect(reads()).toBeGreaterThanOrEqual(1);
});

test("leitura pendurada conta como falha em 10 s e não bloqueia as próximas", async () => {
  const { result } = await mount();
  await goLive();
  const signals: AbortSignal[] = [];
  apiMock.mockReset().mockImplementation((_: string, init: { signal: AbortSignal }) => {
    signals.push(init.signal);
    return new Promise(() => {}); // nunca responde, nem ao cancelamento
  });
  await tick(45_000);
  expect(reads()).toBe(1);
  expect(result.current.status).toBe("live");
  await tick(10_000);
  expect(signals[0].aborted).toBe(true);
  expect(result.current.status).toBe("reconnecting");

  apiMock.mockReset().mockResolvedValue(page(["m1"]));
  await tick(1000);
  await goLive();
  expect(reads()).toBe(1);
  expect(result.current.status).toBe("live");
});

test("rede que só falha na leitura não vira um laço de reconexões", async () => {
  await mount();
  await goLive();
  apiMock.mockRejectedValue(LOST);
  await tick(44_700); // `goLive` já andou 300 ms
  for (const wait of [1, 2, 4]) {
    const before = sockets();
    await tick(wait * 1000 - 1);
    expect(sockets()).toBe(before);
    await tick(1);
    expect(sockets()).toBe(before + 1);
    await goLive(); // assina, mas a leitura que segue falha
  }
});

test("offline sai de Ao vivo; online reconecta e reconcilia sem duplicar", async () => {
  apiMock.mockImplementation(async () => page(["m2", "m1"]));
  const { result } = await both();
  await goLive();
  await tick(10);
  expect(result.current.live.status).toBe("live");

  apiMock.mockRejectedValue(LOST);
  await goes("offline");
  expect(result.current.live.status).not.toBe("live");
  await tick(20_000);
  expect(result.current.live.status).toBe("polling");

  apiMock.mockReset().mockImplementation(async () => page(["m3", "m2", "m1"]));
  const before = sockets();
  await goes("online");
  await tick();
  expect(sockets()).toBe(before + 1); // na hora, sem esperar a próxima tentativa
  await goLive();
  await tick(10);
  expect(result.current.live.status).toBe("live");
  expect(ids(result.current.list.data)).toEqual(["m3", "m2", "m1"]);
  await tick(40_000);
  expect(sockets()).toBe(before + 1); // a tentativa que estava marcada foi cancelada
});

test("voltar ao primeiro plano relê na hora e troca a conexão", async () => {
  const { result } = await mount();
  await goLive();
  const old = ws();
  apiMock.mockClear();
  await act(async () => appState.forEach((listener) => listener("background")));
  expect(old.closedByApp).toBe(false);
  await foreground();
  await tick();
  expect(reads()).toBe(1);
  expect(old.closedByApp).toBe(true);
  expect(sockets()).toBe(2);
  expect(result.current.status).toBe("reconnecting");
  await goLive();
  expect(result.current.status).toBe("live");
});

test("voltar ao primeiro plano enquanto o token não chega não abre duas conexões", async () => {
  let give!: (t: string) => void;
  tokenMock.mockReturnValueOnce(new Promise((r) => (give = r)));
  await mount();
  await foreground();
  await tick();
  await act(async () => give("tok-1"));
  await tick();
  expect(sockets()).toBe(1);
});

test("quem desistiu do WebSocket só relê ao voltar; sem foco não ouve nada", async () => {
  const { result, unmount } = await mount();
  await goLive();
  await drop(4400);
  apiMock.mockClear();
  await foreground();
  await tick();
  expect(reads()).toBe(1);
  expect(sockets()).toBe(1);
  expect(result.current.status).toBe("polling");
  await act(async () => unmount());
  expect([appState.size, network.online.size, network.offline.size]).toEqual([0, 0, 0]);
});

// --- sem WebSocket e ciclo de vida -------------------------------------------------------------------

test("sem WebSocket: polling de 10 s com status polling", async () => {
  uninstall();
  uninstall = installFakeWebSocket(undefined);
  // `undefined` como argumento cairia no padrão: garante a ausência.
  (globalThis as { WebSocket?: unknown }).WebSocket = undefined;
  const { result } = await mount();
  expect(result.current.status).toBe("polling");
  expect(reads()).toBe(0);
  await tick(10_000);
  expect(reads()).toBe(1);
  await tick(20_000);
  expect(reads()).toBe(3);
});

test("em segundo plano não relê, nem ao vivo nem no polling", async () => {
  await mount();
  await goLive();
  apiMock.mockClear();
  await act(async () => appState.forEach((listener) => listener("background")));
  await tick(90_000);
  await drop(4400);
  await tick(30_000);
  expect(reads()).toBe(0);
  await foreground();
  await tick();
  expect(reads()).toBe(1);
  await tick(10_000);
  expect(reads()).toBe(2);
});

test("fecha e limpa os timers ao desmontar", async () => {
  const { unmount } = await mount();
  await goLive();
  apiMock.mockClear();
  await act(async () => event()); // releitura agendada
  const socket = ws();
  await act(async () => unmount());
  expect(socket.closedByApp).toBe(true);
  await act(async () => socket.serverClose(1006)); // fechamento tardio não reconecta
  await tick(60_000);
  expect(sockets()).toBe(1);
  expect(reads()).toBe(0);
});

test("desmontar antes de o token chegar não abre conexão", async () => {
  let give!: (t: string) => void;
  tokenMock.mockReturnValue(new Promise((r) => (give = r)));
  const { unmount } = await mount();
  await act(async () => unmount());
  await act(async () => give("tok-1"));
  await tick(60_000);
  expect(sockets()).toBe(0);
});

test("sem foco fecha e não faz polling; ao voltar reconecta e relê", async () => {
  await mount();
  await goLive();
  apiMock.mockClear();
  await act(async () => mockSetFocused(false));
  expect(ws().closedByApp).toBe(true);
  await tick(60_000);
  expect(sockets()).toBe(1);
  expect(reads()).toBe(0);

  await act(async () => mockSetFocused(true));
  await tick();
  expect(sockets()).toBe(2);
  await goLive();
  expect(reads()).toBe(1);
});

// --- a lista em cache --------------------------------------------------------------------------------

type Pages = InfiniteData<MessagePage, string | null>;
const both = () =>
  setup(() => {
    const live = useChannelLive("c1");
    const list = useMessages("c1");
    // Lidos no render: o TanStack só re-renderiza pelos campos que o componente usa.
    void [list.data, list.hasNextPage];
    return { live, list };
  });
const ids = (data: Pages | undefined) => data?.pages.flatMap((p) => p.items.map((m) => m.id));

test("a primeira página nova entra na lista sem perder nem repetir as antigas", async () => {
  apiMock.mockImplementation(async (path: string) =>
    path.includes("cursor") ? page(["m2", "m1"]) : page(["m4", "m3"], "cur"),
  );
  const { result } = await both();
  await goLive();
  await act(async () => void (await result.current.list.fetchNextPage()));
  await tick(10);
  expect(ids(result.current.list.data)).toEqual(["m4", "m3", "m2", "m1"]);

  // Chega m5; m3 passa para a segunda página do servidor.
  apiMock.mockClear().mockImplementation(async () => page(["m5", "m4"], "cur2"));
  await act(async () => event());
  await tick(310);
  expect(ids(result.current.list.data)).toEqual(["m5", "m4", "m3", "m2", "m1"]);
  expect(apiMock).toHaveBeenCalledTimes(1); // só a primeira página
  expect(result.current.list.hasNextPage).toBe(false);

  // m4 apagada: some da lista.
  apiMock.mockImplementation(async () => page(["m5", "m3"], "cur3"));
  await act(async () => event());
  await tick(310);
  expect(ids(result.current.list.data)).toEqual(["m5", "m3", "m2", "m1"]);
});

test("se a página nova não encosta na lista antiga, recomeça dela em vez de esconder um buraco", async () => {
  apiMock.mockImplementation(async () => page(["m2", "m1"], "a"));
  const { result } = await both();
  await goLive();
  await tick(10);
  apiMock.mockImplementation(async () => page(["m9", "m8"], "b"));
  await act(async () => event());
  await tick(310);
  expect(ids(result.current.list.data)).toEqual(["m9", "m8"]);
  expect(result.current.list.hasNextPage).toBe(true);
});

test("evento durante a paginação não perde a mensagem nova", async () => {
  apiMock.mockImplementation(async () => page(["m3", "m2"], "cur"));
  const { result } = await both();
  await goLive();
  let older!: (p: MessagePage) => void;
  apiMock.mockImplementation((path: string) =>
    path.includes("cursor") ? new Promise((r) => (older = r)) : Promise.resolve(page(["m4", "m3"], "cur2")),
  );
  await act(async () => void result.current.list.fetchNextPage());
  await act(async () => event());
  await tick(310);
  await act(async () => older(page(["m1"])));
  await tick(10);
  expect(ids(result.current.list.data)).toEqual(["m4", "m3", "m2", "m1"]);
});
