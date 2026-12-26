import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { aiErrorMessage, aiKeys, useSendTutorMessage } from "@/api/ai";
import { ApiError } from "@/api/client";
import type { ConversationDetail, TutorMessageIn, TutorMessageOut } from "@/api/types";
import type { AttachmentItem } from "@/features/rede/composer";

import { saveDraft } from "./tutorDrafts";

/** Mensagem minha que a IA ainda não respondeu (ou que falhou). Só existe uma por vez. */
export type PendingMessage = {
  body: TutorMessageIn;
  /**
   * Os arquivos que a mensagem leva (já enviados ao servidor; `body.file_ids` são os ids deles). Ficam na
   * entrada para que a repetição e a conferência usem SEMPRE os mesmos ids, sem subir nada de novo, e para
   * devolvê-los à bandeja se a mensagem não seguir (editar, cota, termos).
   */
  attachments: AttachmentItem[];
  /** `verifying`: falha incerta, conferindo se o servidor ainda vai gravar (sem botões). */
  state: "sending" | "verifying" | "failed" | "sent";
  error: string | null;
  /** Falhou sem resposta clara (rede, 504, 502/503 de proxy): pode ter sido gravada mesmo assim. */
  uncertain: boolean;
  /** Quando este envio saiu (ms): o servidor termina no máximo `SERVER_LATENCY_CEILING_MS` depois. */
  sentAt: number;
  /** Quantas mensagens a conversa tinha ao enviar: só a de posição `baseCount` pode ser esta. */
  baseCount: number;
  /** Com `sent`: id da mensagem do servidor que a substitui. */
  serverId: string | null;
};

/** Fontes e corte da ÚLTIMA resposta. O servidor não as guarda: só valem para ela, na hora. */
export type LastAnswer = { assistantId: string; sources: string[]; truncated: boolean; pdfTruncated: boolean };

type Options = {
  conversationId: string;
  conversation: UseQueryResult<ConversationDetail>;
  /** Fuso do perfil, para a data em que a cota renova. */
  timezone: string | undefined;
  /** Devolve um texto ao campo (cota estourada, "Editar"). */
  restoreText: (text: string) => void;
  /** Devolve à bandeja os anexos de uma mensagem que não seguiu (cota, termos, "Editar mensagem"). */
  restoreAttachments: (items: AttachmentItem[]) => void;
  /** O aceite dos termos acabou: a tela deve levar ao cartão de consentimento do hub. */
  onConsentRequired: () => void;
};

/**
 * Quanto o servidor pode levar para gravar a troca depois de receber a mensagem. `send_message` só grava
 * (e confirma) depois que o modelo responde, e o cliente do provedor faz até 2 chamadas de
 * `AI_CALL_TIMEOUT_SECONDS` (60 s, `core/config.py`) com ~1 s de espera entre elas
 * (`providers/anthropic.py`: `_ATTEMPTS = 2`). 2 x 60 + 1 = 121 s, mais folga para a gravação.
 * Uma queda de rede no app NÃO cancela o servidor: até este prazo a mensagem ainda pode aparecer.
 */
export const SERVER_LATENCY_CEILING_MS = 130_000;
/** De quanto em quanto tempo a conversa é relida durante a conferência. */
export const VERIFY_EVERY_MS = 3_000;
/** Leituras seguidas que falham antes de desistir de conferir (sem rede não adianta esperar). */
export const MAX_FAILED_CHECKS = 3;

/** 409 do Tutor é "conversa cheia" (o servidor limita a 100 mensagens por conversa). */
const CONVERSATION_FULL = "Esta conversa chegou ao limite de mensagens. Comece uma nova conversa.";

const FILE_IN_USE = "Um dos anexos já foi usado em outra mensagem. Use Editar mensagem para trocar o anexo.";
const IMAGE_TOO_BIG = "Uma das imagens tem mais de 5 MB e não pode ser analisada. Use Editar mensagem para trocar o anexo.";
const TOO_MANY_FILES = "Cada mensagem aceita no máximo 3 imagens e 1 PDF. Use Editar mensagem para tirar um anexo.";
const BAD_FILE_TYPE = "Um dos anexos tem um tipo não aceito. Use PNG, JPEG, WebP ou PDF. Use Editar mensagem para trocar o anexo.";

/**
 * Texto de um erro que veio dos ANEXOS da mensagem (nunca o texto cru do servidor). `null` = não é de anexo:
 * vale o texto geral. Os de PDF (`detail.code`) já têm texto próprio em `aiErrorMessage`.
 */
function attachmentFailure(error: unknown, body: TutorMessageIn): string | null {
  if (!(error instanceof ApiError) || !body.file_ids?.length) return null;
  if (error.status === 409 && /em uso/i.test(error.message)) return FILE_IN_USE;
  if (error.status === 422 && typeof error.detail !== "object") {
    if (/imagem grande/i.test(error.message)) return IMAGE_TOO_BIG;
    if (/no m[aá]ximo/i.test(error.message)) return TOO_MANY_FILES;
    if (/tipo de anexo/i.test(error.message)) return BAD_FILE_TYPE;
  }
  return null;
}

const NOT_VERIFIED = "Não foi possível conferir se a mensagem foi enviada. Tente de novo.";
/** Corpo que o cliente inventa quando a resposta não veio da nossa API (proxy, balanceador). */
const GENERIC_BODY = /^Erro \d+$/;

/**
 * O resultado do envio é desconhecido: rede caiu, 504, ou 502/503 sem o corpo da nossa API (um proxy,
 * não o `provider_errors_to_http`, que sempre manda texto). O servidor pode ainda estar trabalhando.
 */
export const isUncertain = (error: unknown) =>
  error instanceof ApiError &&
  (error.network ||
    error.status === 504 ||
    ((error.status === 502 || error.status === 503) && error.detail === undefined && GENERIC_BODY.test(error.message)));

const sameIds = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

/**
 * A troca já está gravada? Pela posição, pelo texto e pelos anexos (a rota não tem chave de idempotência):
 * uma mensagem de mesmo texto com OUTROS arquivos não é a nossa.
 */
function isDelivered(messages: TutorMessageOut[], entry: PendingMessage): boolean {
  if (entry.state === "sent") return entry.serverId !== null && messages.some((m) => m.id === entry.serverId);
  if (entry.state === "sending") return false;
  const at = messages[entry.baseCount];
  return (
    messages.length >= entry.baseCount + 2 &&
    at?.role === "user" &&
    at.content.trim() === (entry.body.text ?? "").trim() &&
    sameIds(
      (at.files ?? []).map((f) => f.id),
      entry.body.file_ids ?? [],
    )
  );
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Envio ao Tutor com a mensagem na tela desde o toque. A rota não tem chave de idempotência, então a
 * repetição reaproveita a MESMA entrada (nunca cria outra bolha) e, quando o resultado do envio
 * anterior é incerto (rede, 504), confere antes no servidor se a mensagem já foi gravada: só reenvia
 * se não foi.
 */
export function useTutorChat({
  conversationId,
  conversation,
  timezone,
  restoreText,
  restoreAttachments,
  onConsentRequired,
}: Options) {
  const queryClient = useQueryClient();
  const send = useSendTutorMessage(conversationId);
  const [pending, setPending] = useState<PendingMessage | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [last, setLast] = useState<LastAnswer | null>(null);
  const messages = useMemo(() => conversation.data?.messages ?? [], [conversation.data]);
  // Um envio (ou conferência) por vez, mesmo com dois toques antes de o estado renderizar.
  const running = useRef(false);
  // A conferência espera por timers: não continua depois de a tela sair.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const refetch = conversation.refetch;

  // A entrada some quando a mensagem do servidor chega à lista: sem buraco nem bolha dobrada.
  const arrived = pending !== null && isDelivered(messages, pending);
  useEffect(() => {
    if (arrived) setPending(null);
  }, [arrived]);

  /**
   * Relê a conversa até a mensagem aparecer, a janela do servidor fechar ou a leitura falhar de vez.
   * `refetch()` NÃO rejeita: no erro devolve `isError` com os dados ANTIGOS, que não provam nada.
   */
  const verify = useCallback(
    async (entry: PendingMessage): Promise<"delivered" | "absent" | "unknown"> => {
      let failures = 0;
      for (;;) {
        const fresh = await refetch();
        if (!alive.current) return "unknown";
        if (fresh.isError || !fresh.data) {
          failures += 1;
          if (failures >= MAX_FAILED_CHECKS) return "unknown";
        } else {
          failures = 0;
          if (isDelivered(fresh.data.messages, { ...entry, state: "verifying" })) return "delivered";
          if (Date.now() >= entry.sentAt + SERVER_LATENCY_CEILING_MS) return "absent";
        }
        await sleep(VERIFY_EVERY_MS);
        if (!alive.current) return "unknown";
      }
    },
    [refetch],
  );

  /** Confere e decide: entregue (some a entrada), ausente (falha com retry seguro) ou sem como saber. */
  const settle = useCallback(
    async (entry: PendingMessage, failure: string, resend?: (entry: PendingMessage) => Promise<void>) => {
      setPending({ ...entry, state: "verifying", error: null });
      const outcome = await verify(entry);
      if (!alive.current) return;
      if (outcome === "delivered") return void setPending(null);
      if (outcome === "unknown") {
        return void setPending({ ...entry, state: "failed", uncertain: true, error: NOT_VERIFIED });
      }
      // Passou o prazo do servidor e a mensagem não está lá: reenviar não duplica.
      if (resend) return resend(entry);
      setPending({ ...entry, state: "failed", uncertain: false, error: failure });
    },
    [verify],
  );

  /** Um envio. Quem chama já segurou `running`. */
  const attempt = useCallback(
    async (original: PendingMessage): Promise<void> => {
      const entry: PendingMessage = { ...original, sentAt: Date.now() };
      setNotice(null);
      setPending({ ...entry, state: "sending", error: null, uncertain: false });
      try {
        const sent = await send.mutateAsync(entry.body);
        setLast({
          assistantId: sent.assistant_message.id,
          sources: sent.sources_used,
          truncated: sent.truncated,
          pdfTruncated: sent.pdf_truncated,
        });
        setPending({ ...entry, state: "sent", error: null, uncertain: false, serverId: sent.user_message.id });
      } catch (error) {
        const info = aiErrorMessage(error, { timezone });
        const text = entry.body.text ?? "";
        if (info.code === "quota_exceeded") {
          // Esperar não resolve até a cota renovar: o texto volta ao campo em vez de uma bolha com retry inútil.
          setPending(null);
          restoreText(text);
          restoreAttachments(entry.attachments);
          setNotice(info.text);
        } else if (info.code === "consent_required") {
          setPending(null);
          saveDraft(conversationId, text, entry.attachments);
          void queryClient.invalidateQueries({ queryKey: aiKeys.consent });
          onConsentRequired();
        } else if (isUncertain(error)) {
          // O servidor pode ainda estar no modelo: espera a janela antes de oferecer reenvio.
          await settle(entry, info.text);
        } else {
          const files = attachmentFailure(error, entry.body);
          const full = error instanceof ApiError && error.status === 409 && !files;
          setPending({ ...entry, state: "failed", error: files ?? (full ? CONVERSATION_FULL : info.text), uncertain: false });
        }
      }
    },
    [send, timezone, restoreText, restoreAttachments, conversationId, queryClient, onConsentRequired, settle],
  );

  /** Segura `running` durante todo o trabalho; um segundo toque no meio não faz nada. */
  const exclusive = useCallback(async (work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    try {
      await work();
    } finally {
      running.current = false;
    }
  }, []);

  /** Mensagem nova, com os anexos já enviados (`body.file_ids`). Ignorada se já há uma a caminho ou com falha. */
  const submit = useCallback(
    (body: TutorMessageIn, attachments: AttachmentItem[] = []) => {
      if (pending || running.current) return false;
      const entry: PendingMessage = {
        body,
        attachments,
        state: "sending",
        error: null,
        uncertain: false,
        sentAt: Date.now(),
        baseCount: messages.length,
        serverId: null,
      };
      void exclusive(() => attempt(entry));
      return true;
    },
    [pending, exclusive, attempt, messages.length],
  );

  const retry = useCallback(async () => {
    if (!pending || pending.state !== "failed") return;
    const entry = pending;
    await exclusive(async () => {
      if (!entry.uncertain) return attempt(entry);
      // Sem resposta clara: o servidor pode ter gravado. Confere antes e só então reenvia.
      await settle(entry, entry.error ?? "", attempt);
    });
  }, [pending, exclusive, attempt, settle]);

  /** Tira a mensagem que falhou da conversa e devolve o texto e os anexos ao campo. */
  const edit = useCallback(() => {
    if (!pending || pending.state !== "failed") return;
    restoreText(pending.body.text ?? "");
    restoreAttachments(pending.attachments);
    setPending(null);
  }, [pending, restoreText, restoreAttachments]);

  return {
    pending: pending && !arrived ? pending : null,
    /** Há uma mensagem a caminho ou que falhou: não se envia outra antes. */
    busy: pending !== null && !arrived,
    thinking: pending?.state === "sending",
    /** Falha incerta: relendo a conversa para ver se a resposta ainda chega (sem botões). */
    verifying: pending?.state === "verifying",
    notice,
    last,
    submit,
    retry,
    edit,
  };
}
