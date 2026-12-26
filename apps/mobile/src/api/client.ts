import { tokens } from "./tokens";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public network = false,
    /** `detail` quando a API o manda como objeto (`{ code, ... }`: consentimento, cota); senão ausente. */
    public detail?: unknown,
    /** Segundos do cabeçalho `Retry-After`, quando vem (429 de cota, 503 de fila cheia). */
    public retryAfter?: number,
  ) {
    super(message);
  }
}

type Init = {
  method?: string;
  body?: unknown;
  /** Cancela a requisição (o TanStack Query passa o `signal` da consulta). */
  signal?: AbortSignal;
};

export const baseUrl = () => process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:8000";

/** Caminho relativo da API (ex.: link assinado de arquivo) vira URL completa; URL absoluta passa. */
export const absoluteUrl = (path: string) => (/^https?:\/\//i.test(path) ? path : `${baseUrl()}${path}`);

let expiredCallback: () => void = () => {};
export function onSessionExpired(cb: () => void): void {
  expiredCallback = cb;
}

async function rawFetch(path: string, init: Init, access?: string): Promise<Response> {
  // FormData (upload): o fetch define o Content-Type com o limite do multipart; não serializa.
  const isForm = typeof FormData !== "undefined" && init.body instanceof FormData;
  const headers: Record<string, string> = isForm ? {} : { "Content-Type": "application/json" };
  if (access) headers.Authorization = `Bearer ${access}`;
  try {
    return await fetch(`${baseUrl()}${path}`, {
      method: init.method ?? "GET",
      headers,
      body: init.body === undefined ? undefined : isForm ? (init.body as FormData) : JSON.stringify(init.body),
      signal: init.signal,
    });
  } catch (e) {
    // Cancelar de propósito não é falta de rede: quem cancelou ignora o erro.
    if (init.signal?.aborted) throw e;
    throw new ApiError(0, "Sem conexão com o servidor", true);
  }
}

// Uma única renovação por vez: o refresh token é de uso único e reusá-lo derruba a sessão.
let refreshing: Promise<boolean> | null = null;

function refreshTokens(): Promise<boolean> {
  refreshing ??= doRefresh().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

async function doRefresh(): Promise<boolean> {
  const current = await tokens.get();
  if (!current) return false;
  const res = await rawFetch("/auth/refresh", {
    method: "POST",
    body: { refresh_token: current.refresh },
  });
  if (!res.ok) {
    // Só um token recusado encerra a sessão; erro do servidor (5xx) é passageiro.
    if (res.status === 401 || res.status === 403) {
      await tokens.clear();
      expiredCallback();
    }
    return false;
  }
  const data = await res.json();
  await tokens.set({ access: data.access_token, refresh: data.refresh_token });
  return true;
}

/** Token de acesso atual, para o que não passa por `api()` (o WebSocket). Nunca em URL nem em log. */
export const getAccessToken = async (): Promise<string | null> => (await tokens.get())?.access ?? null;

/**
 * Troca o token `used`, recusado pelo servidor, pela mesma fila de renovação de `api()`. Se outra
 * chamada já renovou, devolve o atual sem gastar o refresh. `null` = a sessão acabou; o próprio
 * `used` de volta = o servidor falhou agora (5xx). Sem rede, lança `ApiError`.
 */
export async function renewAccessToken(used: string): Promise<string | null> {
  const now = await getAccessToken();
  if (now !== used) return now;
  await refreshTokens();
  return getAccessToken();
}

async function errorFrom(res: Response): Promise<ApiError> {
  let message = `Erro ${res.status}`;
  let detail: unknown;
  try {
    const data = await res.json();
    if (typeof data?.detail === "string") message = data.detail;
    else if (data?.detail !== null && typeof data?.detail === "object") detail = data.detail;
  } catch {
    // corpo vazio ou não-JSON: mantém a mensagem genérica
  }
  const seconds = Number(res.headers?.get?.("Retry-After"));
  return new ApiError(res.status, message, false, detail, Number.isFinite(seconds) && seconds > 0 ? seconds : undefined);
}

export async function api<T>(path: string, init: Init = {}): Promise<T> {
  const isAuthRoute = path.startsWith("/auth/");
  const sent = (await tokens.get())?.access;
  let res = await rawFetch(path, init, isAuthRoute ? undefined : sent);

  if (res.status === 401 && !isAuthRoute) {
    // Se outra chamada já renovou enquanto esta voava, basta repetir com o token novo.
    const now = await tokens.get();
    const alreadyRenewed = now !== null && now.access !== sent;
    if (alreadyRenewed || (await refreshTokens())) {
      res = await rawFetch(path, init, (await tokens.get())?.access);
    }
  }

  if (!res.ok) throw await errorFrom(res);
  return (res.status === 204 ? undefined : await res.json()) as T;
}
