import AsyncStorage from "@react-native-async-storage/async-storage";

import { ApiError } from "@/api/client";
import type { StudySessionBody } from "@/api/learn";

const KEY = "estudos.pendingSessions.v1";

/** 4xx permanente: repetir o mesmo corpo nunca vai dar certo (401, 408 e 429 voltam a tentar). */
export function isPermanentRejection(e: unknown): boolean {
  return (
    e instanceof ApiError &&
    !e.network &&
    e.status >= 400 &&
    e.status < 500 &&
    ![401, 408, 429].includes(e.status)
  );
}

export async function loadPending(): Promise<StudySessionBody[]> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter(
          (b): b is StudySessionBody => typeof b === "object" && b !== null && typeof b.client_id === "string",
        )
      : [];
  } catch {
    return [];
  }
}

async function write(list: StudySessionBody[]): Promise<void> {
  try {
    if (list.length === 0) await AsyncStorage.removeItem(KEY);
    else await AsyncStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // melhor esforço
  }
}

/** Sessões que o servidor ainda não recebeu. O mesmo `client_id` nunca entra duas vezes. */
export async function enqueue(body: StudySessionBody): Promise<void> {
  const list = await loadPending();
  if (list.some((b) => b.client_id === body.client_id)) return;
  await write([...list, body]);
}

/** Cada limpeza da fila (troca de conta) muda a geração; um envio em curso da anterior para. */
let generation = 0;

export async function clearPending(): Promise<void> {
  generation += 1;
  await write([]);
}

let flushing: Promise<void> | null = null;

/**
 * Uma passada, na ordem: o item sai da fila ao ser aceito ou recusado de vez (4xx). Erro de
 * rede, 5xx, 401/408/429 mantêm o item e interrompem a passada (os seguintes falhariam igual).
 */
export function flushPending(post: (b: StudySessionBody) => Promise<unknown>): Promise<void> {
  if (flushing) return flushing;
  const mine = generation;
  flushing = (async () => {
    for (const item of await loadPending()) {
      // Conta trocada no meio da passada: o que resta é da conta anterior e não pode seguir
      // com as credenciais da nova.
      if (mine !== generation) return;
      try {
        await post(item);
      } catch (e) {
        if (!isPermanentRejection(e)) return;
      }
      if (mine !== generation) return;
      // Relê a fila: algo pode ter sido enfileirado enquanto este envio estava no ar.
      await write((await loadPending()).filter((b) => b.client_id !== item.client_id));
    }
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}
