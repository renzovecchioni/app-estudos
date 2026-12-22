import AsyncStorage from "@react-native-async-storage/async-storage";

import { ApiError } from "@/api/client";
import type { StudySessionBody } from "@/api/learn";
import { clearPending, enqueue, flushPending, loadPending } from "@/lib/pendingSessions";

const body = (n: number): StudySessionBody => ({
  client_id: `00000000-0000-4000-8000-00000000000${n}`,
  subject_id: "s-fis",
  started_at: "2026-12-21T10:00:00.000Z",
  ended_at: "2026-12-21T10:30:00.000Z",
  studied_seconds: 1800,
  method: "free",
  interruptions: 0,
});

beforeEach(async () => {
  await AsyncStorage.clear();
});

test("enfileira na ordem e não duplica o mesmo client_id", async () => {
  await enqueue(body(1));
  await enqueue(body(2));
  await enqueue(body(1));
  expect((await loadPending()).map((b) => b.client_id)).toEqual([body(1).client_id, body(2).client_id]);
});

test("sucesso remove o item; dois itens saem na ordem", async () => {
  await enqueue(body(1));
  await enqueue(body(2));
  const sent: string[] = [];
  await flushPending(async (b) => void sent.push(b.client_id));
  expect(sent).toEqual([body(1).client_id, body(2).client_id]);
  expect(await loadPending()).toEqual([]);
});

test("recusa definitiva (422) remove o item para não travar a fila", async () => {
  await enqueue(body(1));
  await flushPending(async () => {
    throw new ApiError(422, "invalida");
  });
  expect(await loadPending()).toEqual([]);
});

test.each([
  ["rede", new ApiError(0, "Sem conexão", true)],
  ["429", new ApiError(429, "Muitas tentativas")],
  ["500", new ApiError(500, "Erro")],
  ["401", new ApiError(401, "Sessão expirada")],
])("falha por %s mantém o item", async (_n, error) => {
  await enqueue(body(1));
  await flushPending(async () => {
    throw error;
  });
  expect(await loadPending()).toEqual([body(1)]);
});

test("falha que pode passar interrompe a passada: os seguintes não são tentados", async () => {
  await enqueue(body(1));
  await enqueue(body(2));
  const post = jest.fn(async () => {
    throw new ApiError(0, "Sem conexão", true);
  });
  await flushPending(post);
  expect(post).toHaveBeenCalledTimes(1);
  expect(await loadPending()).toHaveLength(2);
});

test("uma passada por chamada: nada de laço mesmo com itens que continuam falhando", async () => {
  await enqueue(body(1));
  const post = jest.fn(async () => {
    throw new ApiError(500, "Erro");
  });
  await flushPending(post);
  expect(post).toHaveBeenCalledTimes(1);
});

test("chamadas simultâneas não enviam o mesmo item duas vezes", async () => {
  await enqueue(body(1));
  const post = jest.fn(async () => {});
  await Promise.all([flushPending(post), flushPending(post)]);
  expect(post).toHaveBeenCalledTimes(1);
});

test("um item enfileirado durante o envio não é perdido", async () => {
  await enqueue(body(1));
  await flushPending(async () => {
    await enqueue(body(2));
  });
  expect((await loadPending()).map((b) => b.client_id)).toEqual([body(2).client_id]);
});

test("trocar de conta no meio do envio interrompe a passada: o resto não vai para a conta nova", async () => {
  await enqueue(body(1));
  await enqueue(body(2));
  const sent: string[] = [];
  await flushPending(async (b) => {
    sent.push(b.client_id);
    await clearPending(); // logout/login enquanto o primeiro envio está no ar
  });
  expect(sent).toEqual([body(1).client_id]);
  expect(await loadPending()).toEqual([]);
});

test("limpar a fila antes de uma passada já iniciada também a cancela", async () => {
  await enqueue(body(1));
  const post = jest.fn(async () => {});
  const running = flushPending(post);
  await clearPending();
  await running;
  expect(post).not.toHaveBeenCalled();
});

test("clearPending esvazia a fila", async () => {
  await enqueue(body(1));
  await clearPending();
  expect(await loadPending()).toEqual([]);
});
