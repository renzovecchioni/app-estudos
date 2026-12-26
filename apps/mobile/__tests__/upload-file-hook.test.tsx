import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react-native";
import { convertFormDataAsync } from "expo/src/winter/fetch/convertFormData";
import type { ReactNode } from "react";
import { Platform } from "react-native";

import { useUploadFile } from "@/api/materials";
import { toFormData } from "@/lib/upload";

jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));

/** O FormData do React Native guarda a parte `{ uri }` como objeto; o do Node a viraria em texto. */
class NativeFormData {
  _parts: [string, unknown][] = [];
  append(name: string, value: unknown) {
    this._parts.push([name, value]);
  }
  entries() {
    return this._parts;
  }
}

class FakeXhr {
  static sent: { method: string; url: string; body: unknown }[] = [];
  static reply = { status: 201, body: '{"id":"f1","mime":"image/png","size_bytes":10}' };
  upload = {};
  onload?: () => void;
  status = 0;
  responseText = "";
  request = { method: "", url: "" };
  open(method: string, url: string) {
    this.request = { method, url };
  }
  setRequestHeader() {}
  getResponseHeader = () => null;
  send(body: unknown) {
    FakeXhr.sent.push({ ...this.request, body });
    this.status = FakeXhr.reply.status;
    this.responseText = FakeXhr.reply.body;
    this.onload?.();
  }
}

const original = { xhr: globalThis.XMLHttpRequest, fetch: globalThis.fetch, form: globalThis.FormData };
let client: QueryClient;
beforeEach(() => {
  process.env.EXPO_PUBLIC_API_URL = "http://api.test";
  FakeXhr.sent = [];
  FakeXhr.reply = { status: 201, body: '{"id":"f1","mime":"image/png","size_bytes":10}' };
  globalThis.XMLHttpRequest = FakeXhr as never;
  // O `fetch` do Expo no aparelho: monta o corpo com o código REAL dele, que recusa a parte `{ uri }`.
  globalThis.fetch = jest.fn(async (_url: string, init?: { body?: unknown }) => {
    await convertFormDataAsync(init?.body as FormData);
    return { ok: true, status: 201, json: async () => ({ id: "f1" }) };
  }) as never;
  client = new QueryClient({ defaultOptions: { mutations: { retry: false, gcTime: Infinity } } });
});
afterEach(() => {
  globalThis.XMLHttpRequest = original.xhr;
  globalThis.fetch = original.fetch;
  globalThis.FormData = original.form;
  client.clear();
  jest.restoreAllMocks();
});

const setup = async () => {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return (await renderHook(() => useUploadFile(), { wrapper })).result;
};

test("no aparelho a parte { uri } chega inteira ao servidor (o fetch do Expo a recusaria)", async () => {
  globalThis.FormData = NativeFormData as never;
  const hook = await setup();
  const form = toFormData({ uri: "file:///cache/foto.png", name: "foto.png", mimeType: "image/png" });
  let out: unknown;
  await act(async () => void (out = await hook.current.mutateAsync(form)));
  expect(out).toEqual({ id: "f1", mime: "image/png", size_bytes: 10 });
  expect(FakeXhr.sent).toEqual([{ method: "POST", url: "http://api.test/files", body: form }]);
  expect((form as unknown as NativeFormData)._parts).toEqual([
    ["file", { uri: "file:///cache/foto.png", name: "foto.png", type: "image/png" }],
  ]);
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

test("na web o File escolhido vai no mesmo caminho", async () => {
  jest.replaceProperty(Platform, "OS", "web");
  const append = jest.spyOn(FormData.prototype, "append");
  const file = new Blob(["x"], { type: "application/pdf" }) as unknown as File;
  const hook = await setup();
  await act(async () => void (await hook.current.mutateAsync(toFormData({ uri: "blob:x", name: "a.pdf", file }))));
  expect(append).toHaveBeenCalledWith("file", file);
  expect(FakeXhr.sent).toHaveLength(1);
  expect(FakeXhr.sent[0].body).toBeInstanceOf(FormData);
});

test("a recusa do servidor chega com o status, para a tela dizer o motivo", async () => {
  FakeXhr.reply = { status: 413, body: '{"detail":"Arquivo grande demais"}' };
  const hook = await setup();
  await act(async () => {
    await expect(hook.current.mutateAsync(new FormData())).rejects.toMatchObject({ status: 413, network: false });
  });
});
