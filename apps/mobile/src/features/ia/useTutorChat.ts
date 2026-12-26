import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { aiErrorMessage, aiKeys, useSendTutorMessage } from "@/api/ai";
import { ApiError } from "@/api/client";
import type { ConversationDetail, TutorMessageIn } from "@/api/types";

import { saveDraft } from "./tutorDrafts";

/** Mensagem minha que a IA ainda não respondeu (ou que falhou). Só existe uma por vez. */
export type PendingMessage = {
  body: TutorMessageIn;
  state: "sending" | "failed" | "sent";
  error: string | null;
  /** Falhou sem resposta clara (rede, 504): pode ter sido gravada mesmo assim. */
  uncertain: boolean;
  /** Quantas mensagens a conversa tinha ao enviar: só a de posição `baseCount` pode ser esta. */
  baseCount: number;
  /** Com `sent`: id da mensagem do servidor que a substitui. */
  serverId: string | null;
};

/** Fontes e corte da ÚLTIMA resposta. O servidor não as guarda: só valem para ela, na hora. */
export type LastAnswer = { assistantId: string; sources: string[]; truncated: boolean };

type Options = {
  conversationId: string;
  conversation: UseQueryResult<ConversationDetail>;
  /** Fuso do perfil, para a data em que a cota renova. */
  timezone: string | undefined;
  /** Devolve um texto ao campo (cota estourada, "Editar"). */
  restoreText: (text: string) => void;
  /** O aceite dos termos acabou: a tela deve levar ao cartão de consentimento do hub. */
  onConsentRequired: () => void;
};

/** 409 do Tutor é "conversa cheia" (o servidor limita a 100 mensagens por conversa). */
const CONVERSATION_FULL = "Esta conversa chegou ao limite de mensagens. Comece uma nova conversa.";

/**
 * Envio ao Tutor com a mensagem na tela desde o toque. A rota não tem chave de idempotência, então a
 * repetição reaproveita a MESMA entrada (nunca cria outra bolha) e, quando o resultado do envio
 * anterior é incerto (rede, 504), confere antes no servidor se a mensagem já foi gravada: só reenvia
 * se não foi.
 */
export function useTutorChat({ conversationId, conversation, timezone, restoreText, onConsentRequired }: Options) {
  const queryClient = useQueryClient();
  const send = useSendTutorMessage(conversationId);
  const [pending, setPending] = useState<PendingMessage | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [last, setLast] = useState<LastAnswer | null>(null);
  const messages = useMemo(() => conversation.data?.messages ?? [], [conversation.data]);
  // Um envio por vez, mesmo com dois toques seguidos antes de o estado renderizar.
  const running = useRef(false);

  // A entrada "enviada" some quando a mensagem do servidor chega à lista: sem buraco nem duplicata.
  const serverId = pending?.state === "sent" ? pending.serverId : null;
  const arrived = serverId !== null && messages.some((m) => m.id === serverId);
  useEffect(() => {
    if (arrived) setPending(null);
  }, [arrived]);

  const run = useCallback(
    async (entry: PendingMessage) => {
      if (running.current) return;
      running.current = true;
      setNotice(null);
      setPending({ ...entry, state: "sending", error: null, uncertain: false });
      try {
        const sent = await send.mutateAsync(entry.body);
        setLast({ assistantId: sent.assistant_message.id, sources: sent.sources_used, truncated: sent.truncated });
        setPending({ ...entry, state: "sent", error: null, uncertain: false, serverId: sent.user_message.id });
      } catch (error) {
        const info = aiErrorMessage(error, { timezone });
        const text = entry.body.text ?? "";
        if (info.code === "quota_exceeded") {
          // Esperar não resolve até a cota renovar: o texto volta ao campo em vez de uma bolha com retry inútil.
          setPending(null);
          restoreText(text);
          setNotice(info.text);
        } else if (info.code === "consent_required") {
          setPending(null);
          saveDraft(conversationId, text);
          void queryClient.invalidateQueries({ queryKey: aiKeys.consent });
          onConsentRequired();
        } else {
          const full = error instanceof ApiError && error.status === 409;
          setPending({
            ...entry,
            state: "failed",
            error: full ? CONVERSATION_FULL : info.text,
            uncertain: error instanceof ApiError && (error.network || error.status === 504),
          });
        }
      } finally {
        running.current = false;
      }
    },
    [send, timezone, restoreText, conversationId, queryClient, onConsentRequired],
  );

  /** Mensagem nova. Ignorada se já há uma a caminho ou com falha. */
  const submit = useCallback(
    (body: TutorMessageIn) => {
      if (pending || running.current) return false;
      void run({ body, state: "sending", error: null, uncertain: false, baseCount: messages.length, serverId: null });
      return true;
    },
    [pending, run, messages.length],
  );

  const retry = useCallback(async () => {
    if (!pending || pending.state !== "failed" || running.current) return;
    if (!pending.uncertain) return void run(pending);
    // Sem resposta clara: o servidor pode ter gravado. Confere antes de mandar de novo.
    setPending({ ...pending, state: "sending", error: null });
    const fresh = await conversation.refetch();
    if (!fresh.data) {
      // Sem como conferir, reenviar poderia duplicar: mantém a falha e deixa o aluno tentar de novo.
      return void setPending({ ...pending, error: "Não foi possível conferir se a mensagem foi enviada. Tente de novo." });
    }
    const at = fresh.data.messages[pending.baseCount];
    const delivered =
      fresh.data.messages.length >= pending.baseCount + 2 &&
      at?.role === "user" &&
      at.content.trim() === (pending.body.text ?? "").trim();
    if (delivered) return void setPending(null);
    void run(pending);
  }, [pending, run, conversation]);

  /** Tira a mensagem que falhou da conversa e devolve o texto ao campo. */
  const edit = useCallback(() => {
    if (!pending || pending.state !== "failed") return;
    restoreText(pending.body.text ?? "");
    setPending(null);
  }, [pending, restoreText]);

  return {
    pending: pending && !arrived ? pending : null,
    /** Há uma mensagem a caminho ou que falhou: não se envia outra antes. */
    busy: pending !== null && !arrived,
    thinking: pending?.state === "sending",
    notice,
    last,
    submit,
    retry,
    edit,
  };
}
