import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { aiErrorMessage, aiKeys, useSendTutorMessage } from "@/api/ai";
import { ApiError } from "@/api/client";
import type { ConversationDetail, TutorMessageIn, TutorMessageOut } from "@/api/types";
import type { AttachmentItem } from "@/features/rede/composer";
import { newClientId } from "@/lib/stopwatch";

import { saveDraft } from "./tutorDrafts";

/** Mensagem minha que a IA ainda não respondeu (ou que falhou). Só existe uma por vez. */
export type PendingMessage = {
  /** Leva o `client_id` sorteado no envio: a repetição manda o MESMO corpo e não grava duas vezes. */
  body: TutorMessageIn & { client_id: string };
  /**
   * Os arquivos que a mensagem leva (já enviados ao servidor; `body.file_ids` são os ids deles). Ficam na
   * entrada para que a repetição use SEMPRE os mesmos ids, sem subir nada de novo, e para devolvê-los à
   * bandeja se a mensagem não seguir (editar, cota, termos).
   */
  attachments: AttachmentItem[];
  /** `verifying`: relendo a conversa para ver se a resposta já chegou (sem botões). */
  state: "sending" | "verifying" | "failed" | "sent";
  error: string | null;
  /**
   * Algum envio desta entrada ficou sem resposta clara: o servidor ainda pode gravá-la, com os anexos.
   * Uma falha posterior não desfaz isso (pode ter vindo antes de o servidor olhar o `client_id`).
   */
  uncertain: boolean;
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

/** De quanto em quanto tempo a conversa é relida enquanto o servidor ainda responde (`in_progress`). */
export const VERIFY_EVERY_MS = 3_000;
/** Releituras antes de devolver o "Tentar de novo" (que é seguro: repete o mesmo `client_id`). */
export const IN_PROGRESS_CHECKS = 20;

/** 409 do Tutor sem código é "conversa cheia" (o servidor limita a 100 mensagens por conversa). */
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

/** A troca já está gravada? O servidor devolve na pergunta o `client_id` com que ela foi enviada. */
function isDelivered(messages: TutorMessageOut[], entry: PendingMessage): boolean {
  if (entry.state === "sent") return messages.some((m) => m.id === entry.serverId);
  if (entry.state === "sending") return false;
  return messages.some((m) => m.client_id === entry.body.client_id);
}

/** O conteúdo de um envio, sem a chave de idempotência. */
const contentOf = ({ client_id: _key, ...body }: TutorMessageIn) => JSON.stringify(body);

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Envio ao Tutor com a mensagem na tela desde o toque. A repetição reaproveita a MESMA entrada (nunca
 * cria outra bolha) e o mesmo `client_id`: se o servidor já gravou, devolve a troca; se ainda está no
 * modelo, responde 409 `in_progress` e a conversa é relida até a resposta aparecer.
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
  // Um envio (ou releitura) por vez, mesmo com dois toques antes de o estado renderizar.
  const running = useRef(false);
  // Envio incerto que voltou ao campo: se for reenviado igual, repete a chave (senão seria cobrado de novo).
  const unresolved = useRef<PendingMessage["body"] | null>(null);
  // A releitura espera por timers: não continua depois de a tela sair.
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
   * Relê a conversa até `checks` vezes: se a mensagem está lá, a entrada some; senão vira falha com
   * "Tentar de novo". `refetch()` não rejeita: no erro devolve `isError` com os dados ANTIGOS.
   */
  const settle = useCallback(
    async (sent: PendingMessage, failure: string, checks: number) => {
      const entry: PendingMessage = { ...sent, uncertain: true };
      setPending({ ...entry, state: "verifying", error: null });
      for (let i = 0; i < checks; i += 1) {
        if (i > 0) await sleep(VERIFY_EVERY_MS);
        if (!alive.current) return;
        const fresh = await refetch();
        if (!alive.current) return;
        if (!fresh.isError && fresh.data && isDelivered(fresh.data.messages, { ...entry, state: "verifying" })) {
          return void setPending(null);
        }
      }
      setPending({ ...entry, state: "failed", error: failure });
    },
    [refetch],
  );

  /** Um envio. Quem chama já segurou `running`. */
  const attempt = useCallback(
    async (entry: PendingMessage): Promise<void> => {
      setNotice(null);
      setPending({ ...entry, state: "sending", error: null });
      try {
        const sent = await send.mutateAsync(entry.body);
        setLast({
          assistantId: sent.assistant_message.id,
          sources: sent.sources_used,
          truncated: sent.truncated,
          pdfTruncated: sent.pdf_truncated,
        });
        setPending({ ...entry, state: "sent", error: null, serverId: sent.user_message.id });
      } catch (error) {
        const info = aiErrorMessage(error, { timezone });
        const text = entry.body.text ?? "";
        if (info.code === "quota_exceeded") {
          // Esperar não resolve até a cota renovar: o texto volta ao campo em vez de uma bolha com retry inútil.
          setPending(null);
          if (entry.uncertain) unresolved.current = entry.body;
          restoreText(text);
          restoreAttachments(entry.attachments);
          setNotice(info.text);
        } else if (info.code === "consent_required") {
          setPending(null);
          saveDraft(conversationId, text, entry.attachments);
          void queryClient.invalidateQueries({ queryKey: aiKeys.consent });
          onConsentRequired();
        } else if (info.code === "in_progress") {
          await settle(entry, info.text, IN_PROGRESS_CHECKS);
        } else if (isUncertain(error)) {
          // Só a resposta pode ter se perdido: uma leitura resolve sem o aluno precisar repetir.
          await settle(entry, info.text, 1);
        } else {
          const files = attachmentFailure(error, entry.body);
          const full = error instanceof ApiError && info.code === "conflict" && !files;
          // `client_id_reused`: a chave não serve mais, então o próximo envio precisa de outra.
          const uncertain = entry.uncertain && info.code !== "client_id_reused";
          setPending({ ...entry, uncertain, state: "failed", error: files ?? (full ? CONVERSATION_FULL : info.text) });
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
      const before = unresolved.current;
      const same = before !== null && contentOf(before) === contentOf(body);
      unresolved.current = null;
      const entry: PendingMessage = {
        body: { ...body, client_id: same ? before.client_id : newClientId() },
        attachments,
        state: "sending",
        error: null,
        uncertain: same,
        serverId: null,
      };
      void exclusive(() => attempt(entry));
      return true;
    },
    [pending, exclusive, attempt],
  );

  const retry = useCallback(async () => {
    if (!pending || pending.state !== "failed") return;
    const entry = pending;
    await exclusive(() => attempt(entry));
  }, [pending, exclusive, attempt]);

  /** Tira a mensagem que falhou da conversa e devolve o texto e os anexos ao campo. */
  const edit = useCallback(() => {
    if (!pending || pending.state !== "failed") return;
    if (pending.uncertain) unresolved.current = pending.body;
    restoreText(pending.body.text ?? "");
    restoreAttachments(pending.attachments);
    setPending(null);
  }, [pending, restoreText, restoreAttachments]);

  /** Arquivos que o servidor ainda pode anexar a um envio incerto: não apagar ao sair. */
  const uncertainFileIds = (): Set<string> =>
    new Set([...(unresolved.current?.file_ids ?? []), ...(pending?.uncertain ? (pending.body.file_ids ?? []) : [])]);

  return {
    uncertainFileIds,
    pending: pending && !arrived ? pending : null,
    /** Há uma mensagem a caminho ou que falhou: não se envia outra antes. */
    busy: pending !== null && !arrived,
    thinking: pending?.state === "sending",
    /** Relendo a conversa para ver se a resposta chegou (sem botões). */
    verifying: pending?.state === "verifying",
    notice,
    last,
    submit,
    retry,
    edit,
  };
}
