import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ApiError } from "@/api/client";
import { cachedMessages, refreshMessages, useSendMessage } from "@/api/communities";
import { socialErrorMessage } from "@/api/social";
import type { MessageOut } from "@/api/types";

export type ReplyTarget = { id: string; name: string };

/** Mensagem minha que o servidor ainda não confirmou. */
export type OutboxEntry = {
  tempId: string;
  body: string;
  replyTo: ReplyTarget | null;
  createdAt: string;
  state: "sending" | "failed";
  error: string | null;
  /** Falhou sem resposta clara (rede, 5xx): pode ter sido gravada mesmo assim. */
  uncertain: boolean;
  /** O que a lista tinha ao enviar: só uma mensagem mais nova que isso pode ser esta. */
  known: ReadonlySet<string>;
  since: number;
};

function isSame(entry: OutboxEntry, m: MessageOut, meId: string): boolean {
  if (m.author.id !== meId || m.body !== entry.body) return false;
  if (entry.known.has(m.id) || Date.parse(m.created_at) < entry.since) return false;
  if (!entry.replyTo || !m.reply_to) return !entry.replyTo && !m.reply_to;
  return "unavailable" in m.reply_to || m.reply_to.id === entry.replyTo.id;
}

/**
 * Entrada -> id da mensagem do servidor que é ela. Sem chave de idempotência na API, o que as liga é
 * autor, texto, alvo e ser nova. Cada mensagem vale para uma entrada; `delivered` são as que já têm dona.
 */
export function matchDelivered(
  entries: OutboxEntry[],
  messages: MessageOut[],
  delivered: ReadonlySet<string>,
  meId: string,
): Map<string, string> {
  const taken = new Set(delivered);
  const found = new Map<string, string>();
  // Quem está sendo enviada agora escolhe primeiro: é a dona mais provável da mensagem nova.
  const open = [
    ...entries.filter((e) => e.state === "sending"),
    ...entries.filter((e) => e.state === "failed" && e.uncertain),
  ];
  for (const entry of open) {
    const match = messages.find((m) => !taken.has(m.id) && isSame(entry, m, meId));
    if (!match) continue;
    taken.add(match.id);
    found.set(entry.tempId, match.id);
  }
  return found;
}

const isUncertain = (error: unknown) =>
  !(error instanceof ApiError) || error.network || error.status >= 500;

function sendErrorMessage(error: unknown, entry: OutboxEntry): string {
  if (entry.replyTo && error instanceof ApiError && error.status === 404) {
    return "A mensagem original não está mais disponível.";
  }
  return socialErrorMessage(error);
}

type State = { entries: OutboxEntry[]; delivered: ReadonlySet<string> };
type Params = { communityId: string; channelId: string; meId: string | undefined; messages: MessageOut[] };

let nextTempId = 0;

/** As mensagens a caminho do canal: aparecem na hora e dão lugar à do servidor, uma por vez. */
export function useOutbox({ communityId, channelId, meId, messages }: Params) {
  const client = useQueryClient();
  const { mutateAsync } = useSendMessage({ communityId, channelId });
  const [{ entries, delivered }, setState] = useState<State>({ entries: [], delivered: new Set() });
  const inFlight = useRef(false); // barra o segundo toque antes de a tela redesenhar
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const settle = useCallback((ids: ReadonlyMap<string, string>) => {
    setState((s) => ({
      entries: s.entries.filter((e) => !ids.has(e.tempId)),
      delivered: new Set([...s.delivered, ...ids.values()]),
    }));
  }, []);
  const update = useCallback((tempId: string, patch: Partial<OutboxEntry>) => {
    setState((s) => ({ ...s, entries: s.entries.map((e) => (e.tempId === tempId ? { ...e, ...patch } : e)) }));
  }, []);

  const post = useCallback(
    async (entry: OutboxEntry) => {
      try {
        const sent = await mutateAsync({
          body: entry.body,
          ...(entry.replyTo ? { reply_to_id: entry.replyTo.id } : {}),
        });
        settle(new Map([[entry.tempId, sent.id]]));
      } catch (error) {
        update(entry.tempId, {
          state: "failed",
          error: sendErrorMessage(error, entry),
          // Uma tentativa anterior sem resposta continua podendo ter sido gravada.
          uncertain: entry.uncertain || isUncertain(error),
        });
      }
    },
    [mutateAsync, settle, update],
  );

  /** `false` se já há um envio em andamento: o texto fica com quem chamou. */
  const send = useCallback(
    (body: string, replyTo: ReplyTarget | null): boolean => {
      if (inFlight.current) return false;
      inFlight.current = true;
      const now = cachedMessages(client, channelId);
      const entry: OutboxEntry = {
        tempId: `temp-${(nextTempId += 1)}`,
        body,
        replyTo,
        createdAt: new Date().toISOString(),
        state: "sending",
        error: null,
        uncertain: false,
        known: new Set(now.map((m) => m.id)),
        since: now.length ? Date.parse(now[0].created_at) : -Infinity,
      };
      setState((s) => ({ ...s, entries: [...s.entries, entry] }));
      void post(entry).finally(() => (inFlight.current = false));
      return true;
    },
    [client, channelId, post],
  );

  /**
   * Se a tentativa anterior pode ter sido gravada, relê a lista antes: achando a mensagem, não envia
   * de novo; sem conseguir conferir, também não.
   */
  const retry = useCallback(
    async (entry: OutboxEntry) => {
      if (inFlight.current || !meId) return;
      inFlight.current = true;
      update(entry.tempId, { state: "sending", error: null });
      try {
        if (entry.uncertain) {
          abort.current = new AbortController();
          const { signal } = abort.current;
          try {
            await refreshMessages(client, channelId, signal);
          } catch (error) {
            update(entry.tempId, { state: "failed", error: socialErrorMessage(error) });
            return;
          }
          if (signal.aborted) return;
          const match = matchDelivered([entry], cachedMessages(client, channelId), delivered, meId);
          if (match.size) return settle(match);
        }
        await post(entry);
      } finally {
        inFlight.current = false;
      }
    },
    [client, channelId, meId, delivered, post, settle, update],
  );

  const discard = useCallback((entry: OutboxEntry) => {
    setState((s) => ({ ...s, entries: s.entries.filter((e) => e.tempId !== entry.tempId) }));
  }, []);

  const matched = useMemo(
    () => (meId ? matchDelivered(entries, messages, delivered, meId) : new Map<string, string>()),
    [entries, messages, delivered, meId],
  );
  // A que falhou e apareceu na lista foi entregue: sai de vez, senão voltaria se a mensagem sumisse.
  useEffect(() => {
    const failed = entries.filter((e) => e.state === "failed" && matched.has(e.tempId));
    if (failed.length) settle(new Map(failed.map((e) => [e.tempId, matched.get(e.tempId)!])));
  }, [entries, matched, settle]);

  const visible = useMemo(() => entries.filter((e) => !matched.has(e.tempId)), [entries, matched]);
  return { entries: visible, sending: entries.some((e) => e.state === "sending"), send, retry, discard };
}
