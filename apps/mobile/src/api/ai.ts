import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from "@tanstack/react-query";

import { formatDateTimeIn } from "@/lib/date";
import { formatInt } from "@/lib/format";

import { ApiError, api } from "./client";
import { readItem, retryTransient } from "./social";
import type {
  AiConsent,
  AiPreferences,
  AiPreferencesIn,
  AiQuotaKey,
  AiUsage,
  ConversationDetail,
  ConversationIn,
  ConversationOut,
  ConversationPage,
  SentTutorMessage,
  TutorMessageIn,
} from "./types";

/**
 * Todas as chaves da IA começam por "ai". Consentimento, uso e preferências são as três que NÃO são
 * conteúdo: o conteúdo (conversas, gerações, gravações) mora nas outras e `DELETE /ai/data` o limpa.
 */
export const aiKeys = {
  all: ["ai"] as const,
  usage: ["ai", "usage"] as const,
  consent: ["ai", "consent"] as const,
  preferences: ["ai", "preferences"] as const,
  /** Lista de conversas do Tutor (todas as páginas). */
  conversations: ["ai", "conversations"] as const,
  /** Uma conversa com as mensagens. Chave à parte: invalidar a lista não relê todas as conversas. */
  conversation: (id: string) => ["ai", "conversation", id] as const,
};

const SETTINGS_KEYS = new Set<unknown>(["usage", "consent", "preferences"]);
const isAiContent = (key: readonly unknown[]) => key[0] === "ai" && !SETTINGS_KEYS.has(key[1]);

export const DEFAULT_PREFERENCES: AiPreferences = { styles: [], education_level: null, notes: null };

// --- mensagens de erro -------------------------------------------------------------------------

export type AiError = { code: string; text: string };

const GENERIC = "Não foi possível concluir. Tente de novo.";

/** Texto por código (da API ou de `error_code` de geração e gravação). Nunca repete texto do servidor. */
const CODE_TEXT: Record<string, string> = {
  consent_required: "Aceite os termos de uso da IA para continuar.",
  history_not_allowed:
    "O histórico de erros só pode ser usado por maiores de 18 anos com data de nascimento informada.",
  recording_not_allowed: "Você não pode gravar aulas com esta conta.",
  output_too_long: "A resposta passou do limite de tamanho. Tente com um trecho menor.",
  not_retryable: "Esta gravação falhou por um motivo que se repete: não adianta tentar de novo. Apague e grave outra vez.",
  duration_mismatch: "A duração do áudio não bate com a informada. Grave e envie de novo.",
  duration_unknown: "Não foi possível medir a duração do áudio. Grave e envie de novo.",
  no_speech: "O áudio não tem nenhuma fala reconhecível.",
  job_lost: "O processamento foi interrompido. Tente de novo.",
  audio_missing: "O áudio desta gravação não está mais disponível.",
  encrypted: "O PDF está protegido por senha. Envie uma versão sem senha.",
  empty: "O PDF não tem páginas.",
  no_text: "O PDF não tem texto selecionável (talvez seja um documento escaneado).",
  too_many_pages: "O PDF tem páginas demais para a análise.",
  unreadable: "Não foi possível ler o PDF. O arquivo pode estar corrompido.",
  busy: "A fila de leitura está ocupada agora. Tente de novo em alguns segundos.",
  invalid_output: "A IA devolveu uma resposta em formato inválido. Tente de novo.",
  refused: "A IA não pôde atender a este pedido.",
  provider_error: "O provedor de IA não conseguiu responder agora. Tente de novo em instantes.",
  timeout: "A IA demorou demais para responder. Tente de novo.",
  unavailable: "A IA não está disponível agora. Os recursos gratuitos do app continuam funcionando.",
  source_missing: "O material de origem não existe mais.",
  source_unreadable: "Não foi possível ler o material de origem.",
  internal_error: GENERIC,
};

/** Texto de um `error_code` guardado em geração ou gravação que falhou. */
export const aiCodeText = (code: string | null | undefined): string => (code && CODE_TEXT[code]) || GENERIC;

const STATUS: Record<number, [string, string]> = {
  404: ["not_found", "Isto não está mais disponível."],
  409: ["conflict", "Isso já foi feito ou há pedidos demais em andamento. Espere um pouco e tente de novo."],
  413: ["too_large", "O arquivo é grande demais."],
  415: ["unsupported_type", "Esse tipo de arquivo não é aceito."],
  422: ["invalid", "Confira os dados e tente de novo."],
  502: ["provider_error", CODE_TEXT.provider_error],
  503: ["unavailable", CODE_TEXT.unavailable],
  504: ["timeout", CODE_TEXT.timeout],
};

const QUOTA_NOUN: Record<AiQuotaKey, string> = {
  daily_chat: "mensagens do Tutor de hoje",
  daily_generations: "criações de material de hoje",
  monthly_tokens: "tokens deste mês",
  monthly_recording_minutes: "minutos de gravação deste mês",
};

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" ? (v as Record<string, unknown>) : null;

function quotaText(detail: Record<string, unknown>, timezone?: string): string {
  const noun = QUOTA_NOUN[detail.which as AiQuotaKey];
  const used = typeof detail.used === "number" ? detail.used : null;
  const limit = typeof detail.limit === "number" ? detail.limit : null;
  const reset = typeof detail.resets_at === "string" ? ` A cota renova em ${formatDateTimeIn(detail.resets_at, timezone)}.` : "";
  if (noun && used !== null && limit !== null) return `Você usou ${formatInt(used)} de ${formatInt(limit)} ${noun}.${reset}`;
  return `Você atingiu o limite de uso da IA.${reset}`;
}

/**
 * Código estável e texto em português para mostrar. Lê `detail` em objeto (403 de consentimento, 429 de
 * cota) e o `Retry-After`; o texto cru do servidor ou do provedor nunca é mostrado.
 * `timezone` é o do perfil: é nele que o dia e o mês de cota renovam.
 */
export function aiErrorMessage(error: unknown, opts: { timezone?: string } = {}): AiError {
  if (!(error instanceof ApiError)) return { code: "unknown", text: GENERIC };
  if (error.network) return { code: "network", text: "Sem conexão com a internet. Verifique e tente de novo." };
  const detail = asRecord(error.detail);
  const code = typeof detail?.code === "string" ? detail.code : null;

  if (code === "quota_exceeded") return { code, text: quotaText(detail!, opts.timezone) };
  if (code === "busy" || (error.status === 503 && !code && error.retryAfter)) {
    const when = error.retryAfter ? `em ${error.retryAfter} s` : "em alguns segundos";
    return { code: "busy", text: `A fila de leitura está ocupada agora. Tente de novo ${when}.` };
  }
  if (code && CODE_TEXT[code]) return { code, text: CODE_TEXT[code] };
  if (error.status === 429)
    return { code: "rate_limited", text: "Muitas ações em pouco tempo. Aguarde um instante e tente de novo." };
  const byStatus = STATUS[error.status];
  return byStatus ? { code: byStatus[0], text: byStatus[1] } : { code: "unknown", text: GENERIC };
}

// --- uso, consentimento e preferências ---------------------------------------------------------

/** 503 é "IA fora do ar": repetir não muda nada e só atrasa o aviso. */
const retryUsage = (count: number, error: Error) =>
  retryTransient(count, error) && !(error instanceof ApiError && error.status === 503);

/** Cotas e estado do provedor. Funciona sem consentimento e sem chave configurada. */
export const useAiUsage = () =>
  useQuery({ queryKey: aiKeys.usage, queryFn: () => api<AiUsage>("/ai/usage"), retry: retryUsage });

export const useConsent = () =>
  useQuery({ queryKey: aiKeys.consent, queryFn: () => api<AiConsent>("/ai/consent"), retry: retryTransient });

/**
 * Aceita os termos (idempotente). Também liga ou desliga o histórico de quem já aceitou: o PUT é o
 * mesmo. `use_history=true` para menor restrito dá 403 (`history_not_allowed`).
 */
export function useAcceptConsent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (useHistory: boolean) =>
      api<AiConsent>("/ai/consent", { method: "PUT", body: { accept: true, use_history: useHistory } }),
    onSuccess: (consent) => queryClient.setQueryData(aiKeys.consent, consent),
  });
}

/** Revoga: bloqueia novos usos e NÃO apaga conteúdo (apagar é `useDeleteAiData`). */
export function useRevokeConsent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>("/ai/consent", { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: aiKeys.consent }),
  });
}

export const usePreferences = () =>
  useQuery({
    queryKey: aiKeys.preferences,
    queryFn: () => api<AiPreferences>("/ai/preferences"),
    retry: retryTransient,
  });

export function useSavePreferences() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: AiPreferencesIn) => api<AiPreferences>("/ai/preferences", { method: "PUT", body }),
    onSuccess: (saved) => queryClient.setQueryData(aiKeys.preferences, saved),
  });
}

/** Volta ao padrão (a API apaga a linha). */
export function useResetPreferences() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>("/ai/preferences", { method: "DELETE" }),
    onSuccess: () => queryClient.setQueryData(aiKeys.preferences, DEFAULT_PREFERENCES),
  });
}

/** Tira do cache tudo o que é conteúdo de IA (conversas, gerações, gravações); o resto fica. */
export const dropAiContent = (queryClient: QueryClient) =>
  queryClient.removeQueries({ predicate: (q) => isAiContent(q.queryKey) });

/**
 * Apaga conversas, gerações e gravações (áudios e transcrições inclusos). Funciona sem consentimento
 * ativo. Não apaga o que já foi salvo nas matérias ou publicado, nem consentimento e preferências.
 */
export function useDeleteAiData() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>("/ai/data", { method: "DELETE" }),
    onSuccess: () => dropAiContent(queryClient),
  });
}

// --- Tutor -------------------------------------------------------------------------------------

const enc = encodeURIComponent;

/** Conversas do Tutor, da usada mais recentemente à mais antiga, de página em página. */
export const useConversations = () =>
  useInfiniteQuery({
    queryKey: aiKeys.conversations,
    queryFn: ({ pageParam, signal }) =>
      api<ConversationPage>(`/ai/conversations${pageParam ? `?cursor=${enc(pageParam)}` : ""}`, { signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    retry: retryTransient,
  });

export const flattenConversations = (data: InfiniteData<ConversationPage> | undefined): ConversationOut[] =>
  data?.pages.flatMap((page) => page.items) ?? [];

/** Uma conversa e as mensagens, da mais antiga à mais nova. O 404 vence o cache (conversa apagada). */
export const useConversation = (id: string) =>
  useQuery({
    queryKey: aiKeys.conversation(id),
    queryFn: ({ client, queryKey }) => readItem<ConversationDetail>(client, queryKey, `/ai/conversations/${enc(id)}`),
    enabled: id !== "",
    retry: retryTransient,
  });

/** Abre uma conversa (opcionalmente sobre uma matéria ou questão). Não chama o modelo. */
export function useCreateConversation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: ConversationIn = {}) => api<ConversationOut>("/ai/conversations", { method: "POST", body }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: aiKeys.conversations }),
  });
}

/**
 * Envia uma mensagem e devolve a resposta inteira (sem streaming). A rota NÃO tem chave de
 * idempotência: reenviar o mesmo corpo grava de novo. Por isso quem repete depois de um erro de rede
 * confere antes se a conversa já tem a mensagem (ver `useTutorChat`). Ao dar certo, a pergunta e a
 * resposta entram no cache da conversa e a lista e o uso são relidos.
 */
export function useSendTutorMessage(conversationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: TutorMessageIn) =>
      api<SentTutorMessage>(`/ai/conversations/${enc(conversationId)}/messages`, { method: "POST", body }),
    onSuccess: (sent) => {
      queryClient.setQueryData<ConversationDetail>(aiKeys.conversation(conversationId), (cached) => {
        if (!cached || cached.messages.some((m) => m.id === sent.user_message.id)) return cached;
        return {
          ...cached,
          message_count: cached.message_count + 2,
          messages: [...cached.messages, sent.user_message, sent.assistant_message],
        };
      });
      // Título e data de uso vêm do servidor (o título nasce da primeira mensagem).
      void queryClient.invalidateQueries({ queryKey: aiKeys.conversation(conversationId) });
      void queryClient.invalidateQueries({ queryKey: aiKeys.conversations });
      void queryClient.invalidateQueries({ queryKey: aiKeys.usage });
    },
  });
}

/** Apaga a conversa, as mensagens e os arquivos anexados. A tela que chama decide para onde ir. */
export function useDeleteConversation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/ai/conversations/${enc(id)}`, { method: "DELETE" }),
    onSuccess: (_void, id) => {
      queryClient.removeQueries({ queryKey: aiKeys.conversation(id) });
      void queryClient.invalidateQueries({ queryKey: aiKeys.conversations });
    },
  });
}
