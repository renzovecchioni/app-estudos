import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { AppState } from "react-native";

import { communitiesHref } from "@/features/comunidades/routes";

import { ApiError, baseUrl, getAccessToken, renewAccessToken } from "./client";
import { forgetChannel, refreshMessages } from "./communities";

/**
 * `live`: assinado, as mudanças chegam na hora. `reconnecting`: conectando, ou a conexão acabou de
 * cair. `polling`: sem tempo real, relê a cada 10 s (e, se fizer sentido, segue tentando conectar).
 */
export type LiveStatus = "live" | "reconnecting" | "polling";

const DEBOUNCE_MS = 300;
const POLL_MS = 10_000;
/** Ao vivo, confere a lista mesmo sem evento: uma conexão meio aberta fica muda e nunca avisa que caiu. */
const LIVE_READ_MS = 45_000;
/** O `fetch` não tem prazo: sem este, uma leitura pendurada impediria todas as seguintes. */
const READ_TIMEOUT_MS = 10_000;
const RETRY_FIRST_MS = 1000;
const RETRY_MAX_MS = 30_000;
/** Do início da conexão até a assinatura confirmada; depois disso conta como falha. */
const CONNECT_TIMEOUT_MS = 10_000;

const CLOSE_BAD_FRAME = 4400;
const CLOSE_UNAUTHENTICATED = 4401;

const wsUrl = () => `${baseUrl().replace(/^http/i, "ws")}/ws`;

function parseFrame(data: unknown): { type?: unknown } | null {
  try {
    const frame: unknown = JSON.parse(String(data));
    return frame && typeof frame === "object" ? frame : null;
  } catch {
    return null;
  }
}

/** Roda `read` com prazo: ao estourar, cancela o pedido e conta como falta de rede. */
async function withTimeout(attempt: AbortController, read: (signal: AbortSignal) => Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new ApiError(0, "Sem resposta do servidor", true));
      attempt.abort();
    }, READ_TIMEOUT_MS);
  });
  try {
    await Promise.race([read(attempt.signal), expired]);
  } finally {
    clearTimeout(timer);
  }
}

/** Na web, avisos do navegador de que a rede caiu ou voltou. No celular não existem. */
function onNetworkChange(listeners: { online: () => void; offline: () => void }): () => void {
  const target = globalThis as Partial<Pick<Window, "addEventListener" | "removeEventListener">>;
  if (typeof target.addEventListener !== "function") return () => {};
  target.addEventListener("online", listeners.online);
  target.addEventListener("offline", listeners.offline);
  return () => {
    target.removeEventListener?.("online", listeners.online);
    target.removeEventListener?.("offline", listeners.offline);
  };
}

type Options = {
  channelId: string;
  client: QueryClient;
  onStatus: (status: LiveStatus) => void;
  /** O usuário deixou de ler o canal. A conexão já foi encerrada. */
  onLost: () => void;
};

/**
 * Mantém um canal atualizado até a função devolvida ser chamada (protocolo em `communities/ws.py`).
 * Uma conexão, uma assinatura. Os quadros só trazem ids: o conteúdo vem sempre da API, que confere o
 * acesso de novo.
 */
function followChannel({ channelId, client, onStatus, onLost }: Options): () => void {
  type Timer = ReturnType<typeof setTimeout> | undefined;
  let attempt: AbortController | undefined; // a leitura em curso
  let stopped = false;
  let gaveUp = false; // o WebSocket não serve aqui: só polling
  let status: LiveStatus | undefined;
  let socket: WebSocket | null = null;
  let subscribed = false;
  let generation = 0; // muda quando a conexão é solta: o que esperava por ela desiste
  let failures = 0; // tentativas seguidas sem assinar e ler
  let renewed = false; // já renovou o token desde a última assinatura
  let connectTimer: Timer;
  let retryTimer: Timer;
  let readTimer: ReturnType<typeof setInterval> | undefined;
  let debounceTimer: Timer;
  let rereadTimer: Timer;
  let reading = false;
  let readAgain = false;
  let hidden = false; // app em segundo plano: os intervalos não releem

  function setStatus(next: LiveStatus) {
    if (next === status) return;
    status = next;
    onStatus(next);
    clearInterval(readTimer);
    if (next === "reconnecting") return;
    readTimer = setInterval(
      () => {
        if (!hidden) void read();
      },
      next === "live" ? LIVE_READ_MS : POLL_MS,
    );
  }

  // --- releitura ---

  /** O primeiro evento marca a hora: uma rajada vira uma leitura e não a adia sem fim. */
  function scheduleRead() {
    debounceTimer ??= setTimeout(() => {
      debounceTimer = undefined;
      void read();
    }, DEBOUNCE_MS);
  }

  /** Uma leitura por vez: uma resposta velha nunca grava por cima de uma mais nova. */
  async function read() {
    readAgain = true;
    if (reading) return;
    reading = true;
    clearTimeout(rereadTimer);
    while (readAgain && !stopped) {
      readAgain = false;
      const during = socket;
      attempt = new AbortController();
      try {
        await withTimeout(attempt, (signal) => refreshMessages(client, channelId, signal));
        // Só aqui: assinar com a API fora do ar não pode zerar a espera e virar um laço.
        if (subscribed) failures = 0;
      } catch (error) {
        if (stopped) return;
        if (error instanceof ApiError && error.status === 404) return lose();
        if (status === "live" && socket === during && error instanceof ApiError && error.network) {
          drop(); // sem rede para ler, a conexão também não vale: a releitura vem ao assinar de novo
        } else if (status !== "polling") {
          // Ao vivo, o próximo evento pode demorar: a mudança anunciada não pode se perder.
          clearTimeout(rereadTimer);
          rereadTimer = setTimeout(() => void read(), POLL_MS);
        }
      }
    }
    reading = false;
  }

  // --- conexão ---

  /** Solta a conexão atual; o que ela ainda mandar é ignorado. */
  function release() {
    clearTimeout(connectTimer);
    generation += 1;
    subscribed = false;
    if (!socket) return;
    const old = socket;
    socket = null;
    old.onopen = old.onmessage = old.onerror = old.onclose = null;
    old.close();
  }

  async function connect() {
    const mine = generation;
    let token: string | null;
    try {
      token = await getAccessToken();
    } catch {
      if (!stopped && mine === generation) retry(false);
      return;
    }
    if (stopped || mine !== generation || token === null) return; // sem sessão: o app já está indo para o login
    const used = token;
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl());
    } catch {
      return retry(false);
    }
    socket = ws;
    connectTimer = setTimeout(() => {
      release();
      retry(false);
    }, CONNECT_TIMEOUT_MS);
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: "auth", token: used }));
      ws.send(JSON.stringify({ type: "subscribe", channel_id: channelId }));
    };
    ws.onmessage = ({ data }) => receive(data);
    ws.onclose = ({ code }) => void closed(code ?? 0, used);
  }

  function receive(data: unknown) {
    switch (parseFrame(data)?.type) {
      case "subscribed":
        clearTimeout(connectTimer);
        subscribed = true;
        renewed = false;
        setStatus("live");
        scheduleRead(); // o que mudou antes da assinatura não gera evento
        break;
      case "event":
        scheduleRead();
        break;
      case "revoked":
        lose();
        break;
      case "error":
        // Assinatura recusada. A API diz se o canal ainda é meu (404 sai dele).
        giveUp();
        void read();
        break;
    }
  }

  async function closed(code: number, used: string) {
    const wasLive = subscribed;
    release();
    const mine = generation;
    if (code === CLOSE_BAD_FRAME) return giveUp(); // repetir os mesmos quadros daria no mesmo
    if (wasLive) setStatus("reconnecting");
    if (code === CLOSE_UNAUTHENTICATED) {
      const again = renewed;
      renewed = true;
      try {
        const token = await renewAccessToken(used);
        if (stopped || mine !== generation || token === null) return;
        // Recusado de novo logo após renovar: espera, para não virar um laço de renovações.
        if (token !== used && !again) return void connect();
      } catch {
        if (stopped || mine !== generation) return;
      }
    }
    retry(wasLive);
  }

  function retry(wasLive: boolean) {
    setStatus(wasLive ? "reconnecting" : "polling");
    const wait = Math.min(RETRY_FIRST_MS * 2 ** failures, RETRY_MAX_MS);
    failures += 1;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => void connect(), wait);
  }

  /** A conexão parece viva mas não é: solta e tenta de novo. */
  function drop() {
    release();
    retry(true);
  }

  /** O app voltou ao primeiro plano ou a rede voltou: a conexão antiga pode estar morta sem avisar. */
  function wake() {
    void read();
    if (gaveUp) return;
    release();
    clearTimeout(retryTimer);
    failures = 0;
    if (status === "live") setStatus("reconnecting");
    void connect();
  }

  /** Desiste do WebSocket enquanto a tela estiver em foco; o polling continua. */
  function giveUp() {
    gaveUp = true;
    release();
    setStatus("polling");
  }

  function lose() {
    stop();
    onLost();
  }

  function stop() {
    stopped = true;
    attempt?.abort();
    release();
    appState.remove();
    unlisten();
    clearTimeout(retryTimer);
    clearTimeout(debounceTimer);
    clearTimeout(rereadTimer);
    clearInterval(readTimer);
  }

  const appState = AppState.addEventListener("change", (next) => {
    hidden = next === "background";
    if (next === "active") wake();
  });
  const unlisten = onNetworkChange({
    online: wake,
    offline: () => {
      if (status === "live") drop();
    },
  });
  if (typeof WebSocket === "undefined") giveUp();
  else {
    setStatus("reconnecting");
    void connect();
  }
  return stop;
}

/**
 * Mantém as mensagens do canal (`useMessages`) em dia enquanto a tela está em foco, e sai do canal
 * se o usuário perder o acesso.
 */
export function useChannelLive(channelId: string): { status: LiveStatus } {
  const client = useQueryClient();
  const router = useRouter();
  const [status, setStatus] = useState<LiveStatus>("reconnecting");
  useFocusEffect(
    useCallback(() => {
      if (channelId === "") return;
      return followChannel({
        channelId,
        client,
        onStatus: setStatus,
        onLost: () => {
          forgetChannel(client, channelId);
          if (router.canGoBack()) router.back();
          else router.replace(communitiesHref());
        },
      });
    }, [channelId, client, router]),
  );
  return { status };
}
