import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ApiError } from "@/api/client";
import { cachedMessages, refreshMessages, useSendMessage } from "@/api/communities";
import { useDeleteFile } from "@/api/materials";
import { socialErrorMessage } from "@/api/social";
import type { MessageOut } from "@/api/types";
import type { AttachmentItem } from "@/features/rede/composer";

export type ReplyTarget = { id: string; name: string };

/** Questão do catálogo escolhida para compartilhar (o trecho que a busca devolve). */
export type SharedQuestion = { id: string; excerpt: string };

/** O que vai numa mensagem. `body` vazio só com anexo ou questão; os anexos já subiram. */
export type MessageDraft = {
  body: string;
  replyTo: ReplyTarget | null;
  attachments: AttachmentItem[];
  question: SharedQuestion | null;
};

/** Mensagem minha que o servidor ainda não confirmou. */
export type OutboxEntry = MessageDraft & {
  tempId: string;
  createdAt: string;
  state: "sending" | "failed";
  error: string | null;
  /** Falhou sem resposta clara (rede, 5xx): pode ter sido gravada mesmo assim. */
  uncertain: boolean;
  /** O que a lista tinha ao enviar: só uma mensagem mais nova que isso pode ser esta. */
  known: ReadonlySet<string>;
  since: number;
};

const fileIds = (entry: OutboxEntry) => entry.attachments.flatMap((a) => (a.fileId ? [a.fileId] : []));

function isSame(entry: OutboxEntry, m: MessageOut, meId: string): boolean {
  if (m.author.id !== meId || (m.body ?? "") !== entry.body) return false;
  if (m.question?.id !== entry.question?.id) return false;
  if (m.attachments.map((a) => a.file_id).join() !== fileIds(entry).join()) return false;
  if (entry.known.has(m.id) || Date.parse(m.created_at) < entry.since) return false;
  if (!entry.replyTo || !m.reply_to) return !entry.replyTo && !m.reply_to;
  return "unavailable" in m.reply_to || m.reply_to.id === entry.replyTo.id;
}

/**
 * Entrada -> id da mensagem do servidor que é ela. Sem chave de idempotência na API, o que as liga é
 * autor, conteúdo, alvo e ser nova. Cada mensagem vale para uma entrada; `delivered` são as que já têm dona.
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
  if (error instanceof ApiError && error.status === 404) {
    // O 404 vale para qualquer parte da mensagem; o texto da API diz qual.
    if (entry.question && /quest/i.test(error.message)) {
      return "Esta questão não está no catálogo. Só questões do catálogo podem ser compartilhadas.";
    }
    if (entry.attachments.length && /arquivo/i.test(error.message)) {
      return "Um dos anexos não está mais disponível. Toque em Editar e anexe de novo.";
    }
    if (entry.replyTo) return "A mensagem original não está mais disponível.";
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

  // Os arquivos de uma mensagem que não foi enviada não ficam para trás quando a tela sai. Se ela foi
  // gravada sem resposta, a API recusa a exclusão (arquivo em uso).
  const { mutate: deleteFile } = useDeleteFile();
  const discardFiles = useCallback(
    (entry: OutboxEntry) => fileIds(entry).forEach((id) => deleteFile(id, { onError: () => {} })),
    [deleteFile],
  );
  const gone = useRef(false);
  const latest = useRef(entries);
  useEffect(() => {
    latest.current = entries;
  }, [entries]);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      latest.current.filter((e) => e.state === "failed").forEach(discardFiles);
    };
  }, [discardFiles]);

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
        const attachment_file_ids = fileIds(entry);
        const sent = await mutateAsync({
          ...(entry.body ? { body: entry.body } : {}),
          ...(attachment_file_ids.length ? { attachment_file_ids } : {}),
          ...(entry.question ? { question_id: entry.question.id } : {}),
          ...(entry.replyTo ? { reply_to_id: entry.replyTo.id } : {}),
        });
        settle(new Map([[entry.tempId, sent.id]]));
      } catch (error) {
        if (gone.current) return discardFiles(entry);
        update(entry.tempId, {
          state: "failed",
          error: sendErrorMessage(error, entry),
          // Uma tentativa anterior sem resposta continua podendo ter sido gravada.
          uncertain: entry.uncertain || isUncertain(error),
        });
      }
    },
    [mutateAsync, settle, update, discardFiles],
  );

  /** `false` se já há um envio em andamento: o rascunho fica com quem chamou. */
  const send = useCallback(
    (draft: MessageDraft): boolean => {
      if (inFlight.current) return false;
      inFlight.current = true;
      const now = cachedMessages(client, channelId);
      const entry: OutboxEntry = {
        ...draft,
        tempId: `temp-${(nextTempId += 1)}`,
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
