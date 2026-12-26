import { ApiError, uploadWithProgress } from "@/api/client";
import { tokens } from "@/api/tokens";

jest.mock("expo-secure-store", () => {
  const store = new Map<string, string>();
  return {
    getItemAsync: async (k: string) => store.get(k) ?? null,
    setItemAsync: async (k: string, v: string) => void store.set(k, v),
    deleteItemAsync: async (k: string) => void store.delete(k),
  };
});

class FakeXhr {
  static all: FakeXhr[] = [];
  static onSend: (xhr: FakeXhr) => void = () => {};
  upload: { onprogress?: (e: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
  onload?: () => void;
  onerror?: () => void;
  ontimeout?: () => void;
  onabort?: () => void;
  status = 0;
  responseText = "";
  retryAfter: string | null = null;
  headers: Record<string, string> = {};
  url = "";
  body: unknown;
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader(k: string, v: string) {
    this.headers[k] = v;
  }
  getResponseHeader = (name: string) => (name === "Retry-After" ? this.retryAfter : null);
  send(body: unknown) {
    this.body = body;
    FakeXhr.all.push(this);
    FakeXhr.onSend(this);
  }
  abort() {
    this.onabort?.();
  }
  reply(status: number, body: string) {
    this.status = status;
    this.responseText = body;
    this.onload?.();
  }
}

const original = { xhr: globalThis.XMLHttpRequest, fetch: globalThis.fetch };
beforeEach(async () => {
  process.env.EXPO_PUBLIC_API_URL = "http://api.test";
  FakeXhr.all = [];
  globalThis.XMLHttpRequest = FakeXhr as never;
  await tokens.set({ access: "a1", refresh: "r1" });
});
afterEach(() => {
  globalThis.XMLHttpRequest = original.xhr;
  globalThis.fetch = original.fetch;
});

test("manda o formulário com o token, informa o progresso e devolve o JSON", async () => {
  FakeXhr.onSend = (x) => {
    x.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 4 });
    x.upload.onprogress?.({ lengthComputable: false, loaded: 2, total: 0 });
    x.reply(202, '{"id":"r1"}');
  };
  const progress = jest.fn();
  const form = new FormData();
  await expect(uploadWithProgress("/x", form, { onProgress: progress })).resolves.toEqual({ id: "r1" });
  expect(FakeXhr.all[0]).toMatchObject({ url: "http://api.test/x", headers: { Authorization: "Bearer a1" }, body: form });
  expect(progress.mock.calls).toEqual([[0.25]]);
});

test("401 renova o token e reenvia uma vez", async () => {
  globalThis.fetch = jest.fn(async () => ({
    ok: true, status: 200, json: async () => ({ access_token: "a2", refresh_token: "r2" }),
  })) as never;
  FakeXhr.onSend = (x) => (x.headers.Authorization === "Bearer a2" ? x.reply(202, "{}") : x.reply(401, "{}"));
  await uploadWithProgress("/x", new FormData());
  expect(FakeXhr.all.map((x) => x.headers.Authorization)).toEqual(["Bearer a1", "Bearer a2"]);
});

test("erro da API traz detail e Retry-After; o de um proxy fica com a mensagem genérica", async () => {
  FakeXhr.onSend = (x) => {
    x.retryAfter = "30";
    x.reply(429, '{"detail":{"code":"quota_exceeded"}}');
  };
  await expect(uploadWithProgress("/x", new FormData())).rejects.toMatchObject({
    status: 429, retryAfter: 30, detail: { code: "quota_exceeded" },
  });
  FakeXhr.onSend = (x) => x.reply(502, "<html>");
  await expect(uploadWithProgress("/x", new FormData())).rejects.toMatchObject({ status: 502, message: "Erro 502" });
});

test("queda de rede é erro de rede; abortar não é", async () => {
  FakeXhr.onSend = (x) => x.onerror?.();
  await expect(uploadWithProgress("/x", new FormData())).rejects.toMatchObject({ network: true });

  FakeXhr.onSend = () => {};
  const controller = new AbortController();
  const sending = uploadWithProgress("/x", new FormData(), { signal: controller.signal });
  const outcome = expect(sending).rejects.toMatchObject({ name: "AbortError" });
  await new Promise((r) => setTimeout(r, 0));
  controller.abort();
  await outcome;
  await expect(sending).rejects.not.toBeInstanceOf(ApiError);
});
