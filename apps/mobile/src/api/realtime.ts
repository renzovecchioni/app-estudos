import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useState } from "react";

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
  const abort = new AbortController();
  let stopped = false;
  let status: LiveStatus | undefined;
  let socket: WebSocket | null = null;
  let subscribed = false;
  let failures = 0; // tentativas seguidas sem chegar a assinar
  let renewed = false; // já renovou o token desde a última assinatura
  let connectTimer: Timer;
  let retryTimer: Timer;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let debounceTimer: Timer;
  let rereadTimer: Timer;
  let reading = false;
  let readAgain = false;

  function setStatus(next: LiveStatus) {
    if (next === status) return;
    status = next;
    onStatus(next);
    clearInterval(pollTimer);
    if (next === "polling") pollTimer = setInterval(() => void read(), POLL_MS);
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
      try {
        await refreshMessages(client, channelId, abort.signal);
      } catch (error) {
        if (stopped) return;
        if (error instanceof ApiError && error.status === 404) return lose();
        // Ao vivo, o próximo evento pode demorar: a mudança anunciada não pode se perder.
        if (status !== "polling") rereadTimer = setTimeout(() => void read(), POLL_MS);
      }
    }
    reading = false;
  }

  // --- conexão ---

  /** Solta a conexão atual; o que ela ainda mandar é ignorado. */
  function release() {
    clearTimeout(connectTimer);
    subscribed = false;
    if (!socket) return;
    const old = socket;
    socket = null;
    old.onopen = old.onmessage = old.onerror = old.onclose = null;
    old.close();
  }

  async function connect() {
    let token: string | null;
    try {
      token = await getAccessToken();
    } catch {
      if (!stopped) retry(false);
      return;
    }
    if (stopped || token === null) return; // sem sessão: o app já está indo para o login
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
        failures = 0;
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
    if (code === CLOSE_BAD_FRAME) return giveUp(); // repetir os mesmos quadros daria no mesmo
    if (wasLive) setStatus("reconnecting");
    if (code === CLOSE_UNAUTHENTICATED) {
      const again = renewed;
      renewed = true;
      try {
        const token = await renewAccessToken(used);
        if (stopped || token === null) return;
        // Recusado de novo logo após renovar: espera, para não virar um laço de renovações.
        if (token !== used && !again) return void connect();
      } catch {
        if (stopped) return;
      }
    }
    retry(wasLive);
  }

  function retry(wasLive: boolean) {
    setStatus(wasLive ? "reconnecting" : "polling");
    const wait = Math.min(RETRY_FIRST_MS * 2 ** failures, RETRY_MAX_MS);
    failures += 1;
    retryTimer = setTimeout(() => void connect(), wait);
  }

  /** Desiste do WebSocket enquanto a tela estiver em foco; o polling continua. */
  function giveUp() {
    release();
    setStatus("polling");
  }

  function lose() {
    stop();
    onLost();
  }

  function stop() {
    stopped = true;
    abort.abort();
    release();
    clearTimeout(retryTimer);
    clearTimeout(debounceTimer);
    clearTimeout(rereadTimer);
    clearInterval(pollTimer);
  }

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
