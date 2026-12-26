import { ApiError, api, getAccessToken, onSessionExpired, renewAccessToken } from "@/api/client";
import { tokens } from "@/api/tokens";

jest.mock("expo-secure-store", () => {
  const store = new Map<string, string>();
  return {
    getItemAsync: async (k: string) => store.get(k) ?? null,
    setItemAsync: async (k: string, v: string) => void store.set(k, v),
    deleteItemAsync: async (k: string) => void store.delete(k),
  };
});

/** Servidor falso com a regra real da API: refresh token rotativo, uso repetido é recusado. */
function fakeServer() {
  const calls = { refresh: [] as string[], data: 0 };
  let validRefresh = "old-refresh";
  let validAccess = "old-access";
  let counter = 0;

  const respond = (status: number, body: unknown = {}) =>
    Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    } as Response);

  const handler = async (url: string, init?: RequestInit) => {
    const path = url.replace("http://api.test", "");
    if (path === "/auth/refresh") {
      const sent = JSON.parse(String(init?.body)).refresh_token as string;
      calls.refresh.push(sent);
      if (sent !== validRefresh) return respond(401, { detail: "Credenciais invalidas" });
      counter += 1;
      validRefresh = `refresh-${counter}`;
      validAccess = `access-${counter}`;
      await new Promise((r) => setTimeout(r, 5));
      return respond(200, { access_token: validAccess, refresh_token: validRefresh });
    }
    if (path === "/auth/login") return respond(401, { detail: "Credenciais invalidas" });
    calls.data += 1;
    const auth = (init?.headers as Record<string, string>)?.Authorization;
    if (auth !== `Bearer ${validAccess}`) return respond(401, { detail: "Credenciais invalidas" });
    return respond(200, { ok: true });
  };
  return { calls, handler, expireAccess: () => (validAccess = "rotated-away") };
}

let server: ReturnType<typeof fakeServer>;

beforeEach(async () => {
  process.env.EXPO_PUBLIC_API_URL = "http://api.test";
  server = fakeServer();
  globalThis.fetch = jest.fn((url: string, init?: RequestInit) => server.handler(url, init)) as never;
  await tokens.set({ access: "stale-access", refresh: "old-refresh" });
  onSessionExpired(() => {});
});

test("401 renova o token uma vez e repete a chamada", async () => {
  await expect(api("/me")).resolves.toEqual({ ok: true });
  expect(server.calls.refresh).toEqual(["old-refresh"]);
  expect(await tokens.get()).toEqual({ access: "access-1", refresh: "refresh-1" });
});

test("duas chamadas simultâneas com 401 geram um único refresh", async () => {
  const [a, b] = await Promise.all([api("/a"), api("/b")]);
  expect(a).toEqual({ ok: true });
  expect(b).toEqual({ ok: true });
  expect(server.calls.refresh).toEqual(["old-refresh"]);
});

test("um refresh token já usado nunca é reenviado", async () => {
  await api("/a");
  server.expireAccess();
  await api("/b");
  expect(server.calls.refresh).toEqual(["old-refresh", "refresh-1"]);
  expect(new Set(server.calls.refresh).size).toBe(server.calls.refresh.length);
});

test("refresh recusado limpa os tokens e avisa que a sessão expirou", async () => {
  await tokens.set({ access: "stale-access", refresh: "ja-usado" });
  const expired = jest.fn();
  onSessionExpired(expired);
  await expect(api("/me")).rejects.toMatchObject({ status: 401 });
  expect(expired).toHaveBeenCalledTimes(1);
  expect(await tokens.get()).toBeNull();
});

test("refresh com erro 500 do servidor preserva os tokens e não desloga", async () => {
  globalThis.fetch = jest.fn(async (url: string) => {
    const status = url.endsWith("/auth/refresh") ? 500 : 401;
    return { ok: false, status, json: async () => ({}) } as Response;
  }) as never;
  const expired = jest.fn();
  onSessionExpired(expired);
  await expect(api("/me")).rejects.toBeInstanceOf(ApiError);
  expect(expired).not.toHaveBeenCalled();
  expect(await tokens.get()).toEqual({ access: "stale-access", refresh: "old-refresh" });
});

test("falha de rede vira ApiError de rede e preserva os tokens", async () => {
  globalThis.fetch = jest.fn(() => Promise.reject(new TypeError("Network request failed"))) as never;
  const err = (await api("/me").catch((e) => e)) as ApiError;
  expect(err).toBeInstanceOf(ApiError);
  expect(err.network).toBe(true);
  expect(await tokens.get()).toEqual({ access: "stale-access", refresh: "old-refresh" });
});

test("401 no login não tenta renovar token", async () => {
  await expect(
    api("/auth/login", { method: "POST", body: { email: "a@a.com", password: "x" } }),
  ).rejects.toMatchObject({ status: 401 });
  expect(server.calls.refresh).toEqual([]);
});

test("corpo FormData vai como está, sem JSON e sem Content-Type fixo", async () => {
  const form = new FormData();
  form.append("campo", "valor");
  await api("/files", { method: "POST", body: form });
  const [, init] = (globalThis.fetch as jest.Mock).mock.calls.at(-1)!;
  expect(init.body).toBe(form);
  expect(init.headers["Content-Type"]).toBeUndefined();
  expect(init.headers.Authorization).toMatch(/^Bearer /);
});

test("corpo JSON continua com Content-Type application/json", async () => {
  await api("/x", { method: "POST", body: { a: 1 } });
  const [, init] = (globalThis.fetch as jest.Mock).mock.calls.at(-1)!;
  expect(init.headers["Content-Type"]).toBe("application/json");
  expect(init.body).toBe('{"a":1}');
});

test("upload com FormData também renova o token e repete a chamada", async () => {
  const form = new FormData();
  form.append("campo", "valor");
  await expect(api("/files", { method: "POST", body: form })).resolves.toEqual({ ok: true });
  expect(server.calls.refresh).toEqual(["old-refresh"]);
  const sent = (globalThis.fetch as jest.Mock).mock.calls.filter(([u]) => String(u).endsWith("/files"));
  expect(sent).toHaveLength(2);
  expect(sent[1][1].body).toBe(form);
});

test("o signal de cancelamento chega ao fetch e o cancelamento não vira erro de rede", async () => {
  const controller = new AbortController();
  globalThis.fetch = jest.fn((_url: string, init?: RequestInit) => {
    expect(init?.signal).toBe(controller.signal);
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }) as never;
  controller.abort();
  const err = (await api("/search?q=ab", { signal: controller.signal }).catch((e) => e)) as Error;
  expect(err).not.toBeInstanceOf(ApiError);
  expect(err.name).toBe("AbortError");
});

// --- corpo de erro estruturado (cota, consentimento) -------------------------------------------

test("detail em objeto e Retry-After chegam ao ApiError; detail em texto continua a mensagem", async () => {
  const body = { code: "quota_exceeded", used: 40, limit: 40 };
  globalThis.fetch = jest.fn(async () => ({
    ok: false,
    status: 429,
    headers: { get: (h: string) => (h.toLowerCase() === "retry-after" ? "120" : null) },
    json: async () => ({ detail: body }),
  })) as never;
  const err = (await api("/ai/conversations").catch((e) => e)) as ApiError;
  expect(err).toBeInstanceOf(ApiError);
  expect(err.status).toBe(429);
  expect(err.detail).toEqual(body);
  expect(err.retryAfter).toBe(120);
  expect(err.message).toBe("Erro 429");

  globalThis.fetch = jest.fn(async () => ({
    ok: false,
    status: 404,
    json: async () => ({ detail: "Não encontrado" }),
  })) as never;
  const plain = (await api("/x").catch((e) => e)) as ApiError;
  expect(plain.message).toBe("Não encontrado");
  expect(plain.detail).toBeUndefined();
  expect(plain.retryAfter).toBeUndefined();
});

// --- token para o WebSocket -------------------------------------------------------------------

test("renewAccessToken renova uma vez só, mesmo junto com uma chamada que levou 401", async () => {
  expect(await getAccessToken()).toBe("stale-access");
  const [token] = await Promise.all([renewAccessToken("stale-access"), api("/me")]);
  expect(token).toBe("access-1");
  expect(await getAccessToken()).toBe("access-1");
  expect(server.calls.refresh).toEqual(["old-refresh"]);
});

test("renewAccessToken não gasta o refresh se outra chamada já renovou", async () => {
  expect(await renewAccessToken("um-token-mais-antigo")).toBe("stale-access");
  expect(server.calls.refresh).toEqual([]);
});

test("renewAccessToken devolve null quando a sessão acabou", async () => {
  await tokens.set({ access: "a", refresh: "recusado" });
  expect(await renewAccessToken("a")).toBeNull();
  expect(await getAccessToken()).toBeNull();
});
