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
  /** Vai como JSON. Arquivo (`FormData`) é com `uploadWithProgress`. */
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

// Conta a sessão do aparelho: muda ao entrar, sair e expirar, nunca numa renovação. Um pedido que começou em
// outra sessão não é repetido, senão o que a conta anterior mandou sairia com o token da nova.
let session = 0;
export const bumpSession = (): void => void (session += 1);

async function rawFetch(path: string, init: Init, access?: string): Promise<Response> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (access) headers.Authorization = `Bearer ${access}`;
  try {
    return await fetch(`${baseUrl()}${path}`, {
      method: init.method ?? "GET",
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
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

/**
 * Renova os tokens agora, pela mesma renovação única de `api()`. `false`: sem sessão, recusada (a sessão
 * acabou) ou falha passageira do servidor. Sem rede, lança `ApiError`.
 */
export const refreshSession = (): Promise<boolean> => refreshTokens();

async function doRefresh(): Promise<boolean> {
  const mine = session;
  const current = await tokens.get();
  if (!current) return false;
  const res = await rawFetch("/auth/refresh", {
    method: "POST",
    body: { refresh_token: current.refresh },
  });
  const data = res.ok ? await res.json() : undefined;
  // Saiu ou trocou de conta com a renovação no ar: a resposta é da sessão anterior e não vale.
  const stored = await tokens.get();
  // Daqui até gravar ou apagar não há `await`: uma saída que comece depois fica na fila atrás desta escrita.
  if (stored?.refresh !== current.refresh || session !== mine) return false;
  if (!res.ok) {
    // Só um token recusado encerra a sessão; erro do servidor (5xx) é passageiro.
    if (res.status === 401 || res.status === 403) {
      bumpSession();
      await tokens.clear();
      expiredCallback();
    }
    return false;
  }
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

/** Erro da API a partir do corpo já lido (`undefined` se vazio ou não-JSON) e do `Retry-After`. */
function makeError(status: number, data: unknown, retryAfter: string | null | undefined): ApiError {
  const body = (data as { detail?: unknown } | null | undefined)?.detail;
  const message = typeof body === "string" ? body : `Erro ${status}`;
  const detail = body !== null && typeof body === "object" ? body : undefined;
  const seconds = Number(retryAfter);
  return new ApiError(status, message, false, detail, Number.isFinite(seconds) && seconds > 0 ? seconds : undefined);
}

async function errorFrom(res: Response): Promise<ApiError> {
  // corpo vazio ou não-JSON: mantém a mensagem genérica
  const data = await res.json().catch(() => undefined);
  return makeError(res.status, data, res.headers?.get?.("Retry-After"));
}

export async function api<T>(path: string, init: Init = {}): Promise<T> {
  const isAuthRoute = path.startsWith("/auth/");
  const mine = session;
  const sent = (await tokens.get())?.access;
  let res = await rawFetch(path, init, isAuthRoute ? undefined : sent);

  if (res.status === 401 && !isAuthRoute && session === mine) {
    // Se outra chamada já renovou enquanto esta voava, basta repetir com o token novo.
    const now = await tokens.get();
    const alreadyRenewed = now !== null && now.access !== sent;
    if (alreadyRenewed || (await refreshTokens())) {
      const access = (await tokens.get())?.access;
      // Saiu ou trocou de conta no meio: vale o 401 original.
      if (session === mine) res = await rawFetch(path, init, access);
    }
  }

  if (!res.ok) throw await errorFrom(res);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

type UploadOptions = {
  /** Fração enviada, de 0 a 1. Em 1 o servidor ainda pode estar guardando o arquivo. */
  onProgress?: (fraction: number) => void;
  /** Aborta o envio: a promessa falha com um erro de nome `AbortError` (não é falta de rede). */
  signal?: AbortSignal;
};

/**
 * Vigia do envio. Numa conexão morta o XHR pode não avisar nada; o que o denuncia é o progresso parar.
 * Não há prazo total: um envio lento, mas andando, nunca é abortado.
 */
/** Sem nenhum byte novo por este tempo, o envio é dado como sem conexão. */
export const UPLOAD_STALL_MS = 60_000;
/** Tudo enviado: o servidor ainda guarda o arquivo antes de responder, e um proxy pode retê-lo. */
export const UPLOAD_RESPONSE_MS = 180_000;
/** O tempo parado é somado de passo em passo: com o app suspenso o relógio anda e o envio não. */
const WATCH_TICK_MS = 5_000;

type RawUpload = { status: number; body: string; retryAfter: string | null };

function sendForm(path: string, form: FormData, access: string | undefined, opts: UploadOptions): Promise<RawUpload> {
  return new Promise((resolve, reject) => {
    const aborted = () => reject(Object.assign(new Error("Envio cancelado"), { name: "AbortError" }));
    if (opts.signal?.aborted) return aborted();
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${baseUrl()}${path}`);
    if (access) xhr.setRequestHeader("Authorization", `Bearer ${access}`);
    let idleMs = 0;
    let sentAll = false;
    const watch = setInterval(() => {
      idleMs += WATCH_TICK_MS;
      if (idleMs < (sentAll ? UPLOAD_RESPONSE_MS : UPLOAD_STALL_MS)) return;
      // Rejeita antes de abortar: para quem chamou é falta de rede, não cancelamento.
      settle(() => reject(new ApiError(0, "Sem conexão com o servidor", true)));
      xhr.abort();
    }, WATCH_TICK_MS);
    const cancel = () => xhr.abort();
    const settle = (finish: () => void) => {
      clearInterval(watch);
      opts.signal?.removeEventListener("abort", cancel);
      finish();
    };
    xhr.upload.onprogress = (e) => {
      idleMs = 0;
      sentAll = e.lengthComputable && e.loaded >= e.total;
      if (e.lengthComputable && e.total > 0) opts.onProgress?.(Math.min(1, e.loaded / e.total));
    };
    xhr.onload = () =>
      settle(() =>
        resolve({ status: xhr.status, body: xhr.responseText, retryAfter: xhr.getResponseHeader("Retry-After") }),
      );
    xhr.onerror = xhr.ontimeout = () => settle(() => reject(new ApiError(0, "Sem conexão com o servidor", true)));
    xhr.onabort = () => settle(aborted);
    opts.signal?.addEventListener("abort", cancel);
    xhr.send(form);
  });
}

/**
 * `POST` multipart, o único caminho de envio de arquivo. Usa `XMLHttpRequest` porque o `fetch` não informa
 * o progresso do envio e, no nativo, o do Expo não aceita a parte `{ uri }` do FormData. Aqui o
 * arquivo vai direto do disco. Renova o token como `api()`: um 401 depois do envio reenvia uma vez.
 */
export async function uploadWithProgress<T>(path: string, form: FormData, opts: UploadOptions = {}): Promise<T> {
  const mine = session;
  const sent = (await getAccessToken()) ?? undefined;
  let res = await sendForm(path, form, sent, opts);
  if (res.status === 401 && sent && session === mine) {
    const renewed = await renewAccessToken(sent);
    if (session === mine && renewed && renewed !== sent) res = await sendForm(path, form, renewed, opts);
  }
  let data: unknown;
  try {
    data = JSON.parse(res.body);
  } catch {
    // corpo vazio ou de um proxy
  }
  if (res.status < 200 || res.status >= 300) throw makeError(res.status, data, res.retryAfter);
  return data as T;
}
