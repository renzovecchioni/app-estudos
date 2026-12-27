import { focusManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";

import { api } from "@/api/client";
import { recallRequest, rememberRequest } from "@/api/generationRequests";
import { useSession } from "@/api/session";
import { tokens } from "@/api/tokens";
import { peekShare, stashShare } from "@/features/ia/aiShare";
import { handOffRecording, peekHandoff } from "@/features/ia/recordingHandoff";
import { stashAsk, takeAsk } from "@/features/ia/tutorAsk";
import {
  keepDraftFiles,
  markMounted,
  markUnmounted,
  saveDraft,
  takeDraft,
  takeDraftAttachments,
  takeStaleDraftFileIds,
} from "@/features/ia/tutorDrafts";
import type { AttachmentItem } from "@/features/rede/composer";
import { useAppFocus } from "@/lib/useAppFocus";
import { Text } from "@/ui/Text";

import { renderScreen } from "./helpers/render";

jest.mock("expo-secure-store", () => {
  const store = new Map<string, string>();
  return {
    getItemAsync: async (k: string) => store.get(k) ?? null,
    setItemAsync: async (k: string, v: string) => void store.set(k, v),
    deleteItemAsync: async (k: string) => void store.delete(k),
  };
});
jest.mock("@/lib/reminders", () => ({ cancelReminder: jest.fn(async () => {}) }));

const file = (fileId: string): AttachmentItem => ({
  key: "anexo-1",
  name: "a.png",
  picked: { uri: "file:///a.png", name: "a.png" },
  mime: "image/png",
  status: "done",
  fileId,
});

/** Tudo o que a conta A deixa na memória do app. `c1` é uma conversa com a tela fora, `c2` outra. */
function seed(client: QueryClient) {
  saveDraft("c1", "texto de A", [file("f1")]);
  keepDraftFiles("c2", [file("f2")]);
  rememberRequest("g1", { kind: "summary", text: "de A" } as never);
  stashShare("m1", "resposta de A");
  handOffRecording({ id: "r1", subjectName: "Física", minutesLeft: 10 });
  stashAsk({ text: "questão de A" });
  client.setQueryData(["me"], { username: "a" });
}

function expectForgotten(client: QueryClient) {
  expect(takeDraft("c1")).toBeNull();
  expect(takeDraftAttachments("c1")).toEqual([]);
  expect(takeStaleDraftFileIds("x")).toEqual([]);
  expect(recallRequest("g1")).toBeUndefined();
  expect(peekShare("m1")).toBeNull();
  expect(peekHandoff()).toBeNull();
  expect(takeAsk()).toBeNull();
  expect(client.getQueryCache().getAll()).toEqual([]);
}

let session: ReturnType<typeof useSession>;
function Probe() {
  session = useSession();
  return <Text>{session.status}</Text>;
}
const accountA = { access: "a", refresh: "ra" };

test("test_sign_out_clears_user_state", async () => {
  await tokens.set(accountA);
  const { client } = await renderScreen(<Probe />);
  seed(client);
  await act(async () => session.signOut());
  expectForgotten(client);
});

test("sessão expirada (renovação recusada) limpa o mesmo estado", async () => {
  await tokens.set(accountA);
  const { client } = await renderScreen(<Probe />);
  seed(client);
  globalThis.fetch = jest.fn(async () => ({ ok: false, status: 401, json: async () => ({}) })) as never;
  await act(async () => void (await api("/me").catch(() => {})));
  expectForgotten(client);
});

test("entrar com outra conta não traz rascunho, anexo nem cache da anterior", async () => {
  const { client } = await renderScreen(<Probe />);
  seed(client); // escrito depois da saída por algo que ainda estava no ar
  await act(async () => session.signIn({ access: "b", refresh: "rb" }));
  expectForgotten(client);
});

test("a tela do Tutor que desmonta por causa da saída não regrava os anexos", async () => {
  await tokens.set(accountA);
  await renderScreen(<Probe />);
  markMounted("c1");
  await act(async () => session.signOut());
  // o cleanup da tela roda depois da limpeza
  markUnmounted("c1");
  keepDraftFiles("c1", [file("f1")]);
  expect(takeDraftAttachments("c1")).toEqual([]);
  // uma tela nova da mesma conversa volta a guardar
  markMounted("c1");
  markUnmounted("c1");
  keepDraftFiles("c1", [file("f3")]);
  expect(takeDraftAttachments("c1")).toEqual([file("f3")]);
});

test("um pedido da conta anterior recusado depois da troca não é repetido com o token da nova", async () => {
  await tokens.set(accountA);
  await renderScreen(<Probe />);
  let answer!: () => void;
  const sent: unknown[] = [];
  globalThis.fetch = jest.fn((_url: string, init: RequestInit) => {
    sent.push((init.headers as Record<string, string>).Authorization);
    // O que vier depois do primeiro (renovação, reenvio) é aceito na hora: o teste falha pela asserção.
    const json = async () => ({ access_token: "b2", refresh_token: "rb2" });
    if (sent.length > 1) return Promise.resolve({ ok: true, status: 200, json });
    return new Promise((resolve) => (answer = () => resolve({ ok: false, status: 401, json: async () => ({}) })));
  }) as never;
  const request = api("/study-sessions", { method: "POST", body: { de: "A" } }).catch((e) => e);
  await act(async () => {});
  await act(async () => session.signOut());
  await act(async () => session.signIn({ access: "b", refresh: "rb" }));
  await act(async () => answer());
  await expect(request).resolves.toMatchObject({ status: 401 });
  expect(sent).toEqual(["Bearer a"]);
  expect(await tokens.get()).toEqual({ access: "b", refresh: "rb" });
});

test("test_focus_manager_follows_app_state", async () => {
  jest.useFakeTimers();
  let change!: (state: AppStateStatus) => void;
  const remove = jest.fn();
  const spy = jest.spyOn(AppState, "addEventListener").mockImplementation((_type, handler) => {
    change = handler as typeof change;
    return { remove };
  });
  const client = new QueryClient();
  client.mount();
  const queryFn = jest.fn(async () => 1);
  const stop = new QueryObserver(client, { queryKey: ["poll"], queryFn, refetchInterval: 1000 }).subscribe(() => {});
  const view = await renderHook(() => useAppFocus());

  await act(async () => change("background"));
  expect(focusManager.isFocused()).toBe(false);
  queryFn.mockClear();
  await act(async () => jest.advanceTimersByTimeAsync(5000));
  expect(queryFn).not.toHaveBeenCalled();

  await act(async () => change("active"));
  expect(focusManager.isFocused()).toBe(true);
  await act(async () => jest.advanceTimersByTimeAsync(1100));
  expect(queryFn).toHaveBeenCalled();

  await view.unmount();
  expect(remove).toHaveBeenCalled();
  stop();
  client.unmount();
  client.clear();
  focusManager.setFocused(undefined);
  spy.mockRestore();
  jest.useRealTimers();
});
