import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from "@tanstack/react-query";

import { useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";

import { formatDateTimeIn } from "@/lib/date";
import { formatInt } from "@/lib/format";

import { ApiError, api, getAccessToken, refreshSession, uploadWithProgress } from "./client";
import { forgetRequest, rememberRequest } from "./generationRequests";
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
  GenerationCreated,
  GenerationDetail,
  GenerationIn,
  GenerationPage,
  GenerationOut,
  GenerationSaved,
  LessonOutput,
  RecordingDetail,
  RecordingIn,
  RecordingNote,
  RecordingOut,
  RecordingPage,
  RecordingPatch,
  RecordingSaveIn,
  TranscriptPage,
  TranscriptSegment,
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
  /** Rascunhos de material gerado (todas as páginas). */
  generations: ["ai", "generations"] as const,
  /** Uma geração com o resultado. */
  generation: (id: string) => ["ai", "generation", id] as const,
  /** Gravações de aula (todas as páginas). */
  recordings: ["ai", "recordings"] as const,
  /** Uma gravação com as notas e o resumo. */
  recording: (id: string) => ["ai", "recording", id] as const,
  /** Os trechos transcritos de uma gravação (todas as páginas). */
  transcript: (id: string) => ["ai", "transcript", id] as const,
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
  maybe_created:
    "Não deu para confirmar se o pedido chegou. Ele pode ter sido criado: confira em Seus rascunhos antes de tentar de novo.",
  maybe_recording:
    "Não deu para confirmar o cadastro da gravação com o servidor. Nada foi gravado nem cobrado. Confira a conexão e tente de novo.",
  in_progress: "A IA ainda está respondendo esta mensagem. Espere um pouco e tente de novo.",
  client_id_reused: "Não foi possível repetir este envio. Use Editar mensagem e envie de novo.",
  invalid_result: "Alguma parte do rascunho ficou em branco ou grande demais. Confira os campos e tente de novo.",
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
  // Falhas de rede com texto próprio: vêm antes do aviso genérico de "sem conexão".
  const unconfirmed = asRecord(error.detail)?.code;
  if (unconfirmed === "maybe_created" || unconfirmed === "maybe_recording")
    return { code: unconfirmed, text: CODE_TEXT[unconfirmed] };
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
 * Aceita os termos (idempotente). Só o cartão do aceite usa: o histórico de quem já aceitou muda com
 * `useSetHistory`. `use_history=true` para menor restrito dá 403 (`history_not_allowed`).
 */
export function useAcceptConsent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (useHistory: boolean) =>
      api<AiConsent>("/ai/consent", { method: "PUT", body: { accept: true, use_history: useHistory } }),
    onSuccess: (consent) => queryClient.setQueryData(aiKeys.consent, consent),
  });
}

/**
 * Liga ou desliga só o histórico. Nunca aceita os termos: se o aceite foi revogado em outro aparelho a API
 * responde 403, e o consentimento é relido para a tela mostrar o estado real.
 */
export function useSetHistory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (useHistory: boolean) =>
      api<AiConsent>("/ai/consent", { method: "PATCH", body: { use_history: useHistory } }),
    onSuccess: (consent) => queryClient.setQueryData(aiKeys.consent, consent),
    onError: () => void queryClient.invalidateQueries({ queryKey: aiKeys.consent }),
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
 * Envia uma mensagem e devolve a resposta inteira (sem streaming). Reenviar o mesmo `client_id` devolve
 * a troca já gravada, ou 409 `in_progress` enquanto a primeira ainda está no modelo (ver
 * `useTutorChat`). Ao dar certo, a pergunta e a resposta entram no cache da conversa e a lista e o uso
 * são relidos.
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

// --- Criar materiais ---------------------------------------------------------------------------

/** Intervalo da releitura de uma geração em andamento. */
export const GENERATION_POLL_MS = 3000;

/** Rascunhos (não inclui os cancelados), do mais novo ao mais antigo, de página em página. */
export const useGenerations = () =>
  useInfiniteQuery({
    queryKey: aiKeys.generations,
    queryFn: ({ pageParam, signal }) =>
      api<GenerationPage>(`/ai/generations${pageParam ? `?cursor=${enc(pageParam)}` : ""}`, { signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    retry: retryTransient,
  });

export const flattenGenerations = (data: InfiniteData<GenerationPage> | undefined): GenerationOut[] =>
  data?.pages.flatMap((page) => page.items) ?? [];

/** Esperas da conferência depois de um erro incerto: o servidor grava e reserva a cota ANTES de responder. */
export const VERIFY_WAIT_MS = 1500;
/** Tolerância entre o relógio do aparelho e o do servidor ao comparar `created_at` com o toque. */
const CLOCK_SKEW_MS = 60_000;

/**
 * Erro em que o POST pode ter chegado ao servidor: sem rede, 504, ou 502/503 de proxy (sem o corpo da
 * nossa API, que traz mensagem própria).
 */
const isUncertain = (error: unknown) =>
  error instanceof ApiError &&
  (error.network || error.status === 504 || ([502, 503].includes(error.status) && /^Erro \d+$/.test(error.message)));

const sameRequest = (g: GenerationOut, req: GenerationIn) =>
  g.kind === req.kind &&
  g.subject_id === req.subject_id &&
  (g.topic_id ?? null) === (req.topic_id ?? null) &&
  (g.count ?? null) === (req.count ?? null);

/**
 * Procura na lista a geração do pedido que pode ter sido criado: mesmo tipo, matéria, assunto e
 * quantidade, criada depois do toque e que não estava na lista de antes. Duas leituras, com espera entre
 * elas (o pedido pode ainda estar chegando). Falha de leitura conta como "não achei". Texto colado e
 * materiais NÃO voltam na lista, então não entram na comparação.
 */
async function findCreated(req: GenerationIn, since: number, known: Set<string>): Promise<GenerationOut | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, VERIFY_WAIT_MS));
    try {
      const page = await api<GenerationPage>("/ai/generations");
      const found = page.items.find(
        (g) => !known.has(g.id) && sameRequest(g, req) && Date.parse(g.created_at) >= since - CLOCK_SKEW_MS,
      );
      if (found) return found;
    } catch {
      // sem conferir: segue para a próxima leitura
    }
  }
  return null;
}

export type CreateGenerationVars = {
  request: GenerationIn;
  /** Geração que falhou e que esta nova tentativa substitui: sai da lista quando a nova é criada. */
  replaces?: string;
};

/**
 * Pede um material à IA. A resposta é `queued`: o trabalho roda no servidor e a tela o acompanha com
 * `useGeneration`. O POST grava a geração e reserva a cota na hora, e NÃO tem chave de idempotência: se a
 * resposta se perde (rede, 504), refazer o pedido cobraria duas vezes. Por isso, depois de um erro
 * incerto o hook confere a lista e, se a geração está lá, devolve-a como sucesso; se não achar, falha
 * com `maybe_created` (a tela avisa que o pedido pode ter sido criado). O pedido guardado para "Tentar
 * de novo" e a limpeza da falha antiga ficam aqui, no `onSuccess` do hook, que roda mesmo se a tela
 * desmontar no meio do POST.
 */
export function useCreateGeneration() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ request, replaces }: CreateGenerationVars): Promise<GenerationCreated> => {
      const since = Date.now();
      const cached = queryClient.getQueryData<InfiniteData<GenerationPage>>(aiKeys.generations);
      const known = new Set(flattenGenerations(cached).map((g) => g.id));
      // A falha que esta tentativa substitui pode não estar na lista em memória e ser recente e igual ao pedido.
      if (replaces) known.add(replaces);
      try {
        return await api<GenerationCreated>("/ai/generations", { method: "POST", body: request });
      } catch (error) {
        if (!isUncertain(error)) throw error;
        const found = await findCreated(request, since, known);
        if (found) return { id: found.id, status: found.status };
        throw new ApiError(0, "Não deu para confirmar o pedido", true, { code: "maybe_created" });
      }
    },
    onSuccess: (created, { request, replaces }) => {
      rememberRequest(created.id, request);
      if (replaces && replaces !== created.id) {
        forgetRequest(replaces);
        queryClient.removeQueries({ queryKey: aiKeys.generation(replaces) });
        // Limpeza em segundo plano: se falhar, a falha antiga só continua na lista de rascunhos.
        void api<void>(`/ai/generations/${enc(replaces)}`, { method: "DELETE" })
          .catch(() => undefined)
          .finally(() => queryClient.invalidateQueries({ queryKey: aiKeys.generations }));
      }
      void queryClient.invalidateQueries({ queryKey: aiKeys.usage });
      void queryClient.invalidateQueries({ queryKey: aiKeys.generations });
    },
    // Pedido que pode ter sido criado: a lista de rascunhos precisa refletir o servidor.
    onError: () => void queryClient.invalidateQueries({ queryKey: aiKeys.generations }),
  });
}

/** A tela está em foco? A releitura periódica só roda com ela à vista. */
function useIsFocused(): boolean {
  const [focused, setFocused] = useState(true);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  return focused;
}

/**
 * Uma geração. Enquanto está `queued` ou `running` relê a cada 3 s; em qualquer estado final, ou sem
 * foco na tela, ou com o app em segundo plano, ou desmontada, não relê. Sair da tela NÃO cancela o
 * trabalho no servidor: só `useDeleteGeneration` (cancelar ou apagar) faz isso. Um erro 4xx na releitura
 * também para o intervalo (a tela decide: aceite no hub ou aviso com "tentar atualizar"). Ao voltar ao foco o
 * `useRefetchOnFocus` da tela lê na hora e o intervalo recomeça. O 404 vence o cache.
 */
export function useGeneration(id: string) {
  const focused = useIsFocused();
  return useQuery({
    queryKey: aiKeys.generation(id),
    queryFn: ({ client, queryKey }) => readItem<GenerationDetail>(client, queryKey, `/ai/generations/${enc(id)}`),
    enabled: id !== "",
    retry: retryTransient,
    // Erro 4xx (consentimento retirado, sessão, 404) não passa sozinho: repetir só gasta o limite de uso.
    refetchInterval: focused
      ? (query) =>
          isGenerationActive(query.state.data?.status) && !isClientError(query.state.error) ? GENERATION_POLL_MS : false
      : false,
  });
}

/** Sem estado final: o servidor ainda trabalha nela, então a tela a relê a cada poucos segundos. */
export const isGenerationActive = (status: string | undefined) => status === "queued" || status === "running";

const isClientError = (error: unknown) => error instanceof ApiError && error.status >= 400 && error.status < 500;

/** Troca o resultado inteiro do rascunho pronto (o servidor valida o mesmo esquema da resposta do modelo). */
export function useEditGeneration(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (result: Record<string, unknown>) =>
      api<GenerationDetail>(`/ai/generations/${enc(id)}`, { method: "PATCH", body: { result } }),
    onSuccess: (updated) => queryClient.setQueryData(aiKeys.generation(id), updated),
  });
}

type SaveGenerationVars = { generationId: string; subjectId: string; title?: string | null };

/**
 * Salva o rascunho na biblioteca da matéria, uma vez só (409 ao repetir): nota, mapa ou exercícios viram
 * material com o selo de IA; cartões viram flashcards. A nota só aparece na matéria depois que a lista de
 * materiais é relida.
 */
export function useSaveGeneration() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ generationId, subjectId, title }: SaveGenerationVars) =>
      api<GenerationSaved>(`/ai/generations/${enc(generationId)}/save`, {
        method: "POST",
        body: { subject_id: subjectId, ...(title ? { title } : {}) },
      }),
    onSuccess: (_saved, { generationId }) => {
      void queryClient.invalidateQueries({ queryKey: ["materials"] });
      void queryClient.invalidateQueries({ queryKey: ["flashcards"] });
      void queryClient.invalidateQueries({ queryKey: aiKeys.generation(generationId) });
      void queryClient.invalidateQueries({ queryKey: aiKeys.generations });
    },
  });
}

/**
 * Apaga o rascunho; em `queued` ou `running` é o cancelamento (o servidor devolve a reserva ou
 * descarta o resultado). O que já foi salvo na biblioteca fica.
 */
export function useDeleteGeneration() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/ai/generations/${enc(id)}`, { method: "DELETE" }),
    onSuccess: (_void, id) => {
      queryClient.removeQueries({ queryKey: aiKeys.generation(id) });
      void queryClient.invalidateQueries({ queryKey: aiKeys.generations });
      void queryClient.invalidateQueries({ queryKey: aiKeys.usage });
    },
  });
}

// --- Gravar aula -------------------------------------------------------------------------------

/**
 * Procura a gravação que um cadastro sem resposta pode ter criado: vazia (`created`), mesma matéria,
 * retenção e título, criada depois do toque. Falha de leitura conta como "não achei".
 */
async function findRecording(req: RecordingIn, since: number, attempts: number): Promise<RecordingOut | null> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, VERIFY_WAIT_MS));
    try {
      const page = await api<RecordingPage>("/recordings");
      const found = page.items.find(
        (r) =>
          r.status === "created" &&
          r.subject_id === req.subject_id &&
          r.retention_days === (req.retention_days ?? 30) &&
          (!req.title || r.title === req.title) &&
          Date.parse(r.created_at) >= since - CLOCK_SKEW_MS,
      );
      if (found) return found;
    } catch {
      // sem conferir: segue para a próxima leitura
    }
  }
  return null;
}

/**
 * Cadastra a gravação ANTES de gravar: é aqui que o servidor diz se há transcrição (503) e registra a
 * autorização. Não cobra minutos, mas cada cadastro ocupa uma das 5 vagas em aberto: depois de um erro
 * incerto confere a lista, e a tentativa seguinte confere outra vez antes de cadastrar de novo.
 */
export function useCreateRecording() {
  const queryClient = useQueryClient();
  /** Hora do primeiro cadastro sem confirmação. */
  const unconfirmedSince = useRef<number | null>(null);
  return useMutation({
    mutationFn: async (request: RecordingIn): Promise<{ id: string }> => {
      const since = unconfirmedSince.current ?? Date.now();
      if (unconfirmedSince.current !== null) {
        const earlier = await findRecording(request, since, 1);
        if (earlier) return earlier;
      }
      try {
        return await api<RecordingDetail>("/recordings", { method: "POST", body: request });
      } catch (error) {
        if (!isUncertain(error)) throw error;
        const found = await findRecording(request, since, 2);
        if (found) return found;
        unconfirmedSince.current = since;
        throw new ApiError(0, "Não deu para confirmar o cadastro", true, { code: "maybe_recording" });
      }
    },
    onSuccess: () => {
      unconfirmedSince.current = null;
      void queryClient.invalidateQueries({ queryKey: aiKeys.recordings });
    },
  });
}

/** Prazo das chamadas curtas em volta do envio do áudio: numa conexão morta o `fetch` pode nunca responder. */
const SHORT_CALL_MS = 20_000;

/** `api()` com prazo: vencido, falha como falta de rede. */
async function apiInTime<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new ApiError(0, "Sem conexão com o servidor", true));
      controller.abort();
    }, SHORT_CALL_MS);
  });
  try {
    return await Promise.race([api<T>(path, { ...init, signal: controller.signal }), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Troca as notas da aula. Só antes do áudio: depois do envio o servidor responde 409. */
export const useSaveNotes = () =>
  useMutation({
    mutationFn: ({ recordingId, notes }: { recordingId: string; notes: RecordingNote[] }) =>
      apiInTime<RecordingDetail>(`/recordings/${enc(recordingId)}/notes`, { method: "PUT", body: { notes } }),
  });

/** Com mais vida que isto no token de acesso, o envio do áudio não gasta o refresh token. */
const FRESH_TOKEN_MS = 5 * 60_000;

/** Quanto falta para o JWT vencer, pelo `exp` do miolo (só leitura, sem conferir a assinatura). Ilegível: 0. */
function tokenLifeMs(token: string | null): number {
  try {
    const payload = token!.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const { exp } = JSON.parse(atob(payload.padEnd(Math.ceil(payload.length / 4) * 4, "="))) as { exp?: unknown };
    return typeof exp === "number" ? exp * 1000 - Date.now() : 0;
  } catch {
    return 0;
  }
}

/**
 * Token novo antes do envio longo, se o atual está perto de vencer, para o envio não chegar vencido e subir
 * tudo duas vezes. Só perto de vencer: se o servidor troca o refresh token (de uso único) e a resposta se
 * perde, a renovação seguinte conta como reuso, derruba a sessão e o áudio não enviado é apagado.
 * É só adiantamento: falhando ou demorando, o envio segue (e renova no 401). A renovação não é cancelada
 * no prazo, pelo mesmo motivo.
 */
async function renewBeforeUpload(): Promise<void> {
  if (tokenLifeMs(await getAccessToken().catch(() => null)) > FRESH_TOKEN_MS) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    refreshSession().catch(() => false),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, SHORT_CALL_MS);
    }),
  ]);
  clearTimeout(timer);
}

/** O servidor já tem o áudio desta gravação? Falha de leitura conta como "não sei" (falso). */
async function audioArrived(id: string, attempts: number): Promise<RecordingDetail | null> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, VERIFY_WAIT_MS));
    try {
      const row = await apiInTime<RecordingDetail>(`/recordings/${enc(id)}`);
      if (row.status !== "created") return row;
    } catch {
      // sem conferir: segue para a próxima leitura
    }
  }
  return null;
}

type UploadAudioVars = {
  recordingId: string;
  /** Campo `file` já preenchido (`toFormData`); a duração entra aqui. */
  form: FormData;
  durationMs: number;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
};

/**
 * Envia o áudio, uma vez só por gravação. O servidor guarda o arquivo, reserva os minutos e enfileira a
 * transcrição na mesma transação, e um segundo envio dá 409: repetir nunca cobra em dobro. Por isso,
 * depois de um erro incerto ou de um 409, basta conferir se a gravação saiu de `created`.
 */
export function useUploadAudio() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ recordingId, form, durationMs, onProgress, signal }: UploadAudioVars) => {
      form.append("duration_ms", String(durationMs));
      await renewBeforeUpload();
      try {
        return await uploadWithProgress<RecordingDetail>(`/recordings/${enc(recordingId)}/audio`, form, { onProgress, signal });
      } catch (error) {
        const conflict = error instanceof ApiError && error.status === 409;
        const arrived = conflict || isUncertain(error) ? await audioArrived(recordingId, conflict ? 1 : 2) : null;
        if (arrived) return arrived;
        throw error;
      }
    },
    onSuccess: (_row, { recordingId }) => {
      void queryClient.invalidateQueries({ queryKey: aiKeys.recording(recordingId) });
      void queryClient.invalidateQueries({ queryKey: aiKeys.recordings });
      void queryClient.invalidateQueries({ queryKey: aiKeys.usage });
    },
  });
}

/** Apaga a gravação em qualquer estado, com áudio e transcrição. A que já não existe (404) conta como apagada. */
export function useDeleteRecording() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      try {
        await apiInTime<void>(`/recordings/${enc(id)}`, { method: "DELETE" });
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) throw error;
      }
    },
    onSuccess: (_void, id) => {
      queryClient.removeQueries({ queryKey: aiKeys.recording(id) });
      queryClient.removeQueries({ queryKey: aiKeys.transcript(id) });
      void queryClient.invalidateQueries({ queryKey: aiKeys.recordings });
      void queryClient.invalidateQueries({ queryKey: aiKeys.usage });
    },
  });
}

/** Intervalo da releitura de uma gravação em processamento: o mesmo das gerações. */
export const RECORDING_POLL_MS = GENERATION_POLL_MS;

/** O servidor ainda trabalha nela (fila, transcrição ou resumo): a tela a relê a cada poucos segundos. */
export const isRecordingActive = (status: string | undefined) =>
  status === "queued" || status === "transcribing" || status === "summarizing";

/** Gravações, da mais nova à mais antiga, de página em página. */
export const useRecordings = () =>
  useInfiniteQuery({
    queryKey: aiKeys.recordings,
    queryFn: ({ pageParam, signal }) =>
      api<RecordingPage>(`/recordings${pageParam ? `?cursor=${enc(pageParam)}` : ""}`, { signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    retry: retryTransient,
  });

export const flattenRecordings = (data: InfiniteData<RecordingPage> | undefined): RecordingOut[] =>
  data?.pages.flatMap((page) => page.items) ?? [];

/**
 * Uma gravação com as notas e o resumo. Enquanto está `queued`, `transcribing` ou `summarizing` relê a cada
 * 3 s; em qualquer outro estado, sem foco na tela ou desmontada, não relê. Um erro 4xx na releitura também
 * para o intervalo (a tela decide o que mostrar). Sair da tela NÃO cancela o trabalho no servidor. O 404
 * vence o cache.
 */
export function useRecording(id: string) {
  const focused = useIsFocused();
  return useQuery({
    queryKey: aiKeys.recording(id),
    queryFn: ({ client, queryKey }) => readItem<RecordingDetail>(client, queryKey, `/recordings/${enc(id)}`),
    enabled: id !== "",
    retry: retryTransient,
    refetchInterval: focused
      ? (query) =>
          isRecordingActive(query.state.data?.status) && !isClientError(query.state.error) ? RECORDING_POLL_MS : false
      : false,
  });
}

/**
 * Os trechos transcritos, em ordem, de página em página. `enabled` é falso antes de a transcrição existir
 * (até `queued` o servidor responde 409). Os trechos entram todos de uma vez, ao fim da transcrição.
 */
export const useTranscript = (id: string, enabled: boolean) =>
  useInfiniteQuery({
    queryKey: aiKeys.transcript(id),
    queryFn: ({ pageParam, signal }) =>
      api<TranscriptPage>(`/recordings/${enc(id)}/transcript${pageParam ? `?cursor=${enc(pageParam)}` : ""}`, { signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: enabled && id !== "",
    retry: retryTransient,
  });

export const flattenTranscript = (data: InfiniteData<TranscriptPage> | undefined): TranscriptSegment[] =>
  data?.pages.flatMap((page) => page.items) ?? [];

/** Troca o resumo inteiro da gravação pronta; o servidor guarda o `needs_review` que o aluno deixou. */
export function useEditOutput(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (output: LessonOutput) =>
      api<RecordingDetail>(`/recordings/${enc(id)}/output`, { method: "PATCH", body: { output } }),
    onSuccess: (updated) => queryClient.setQueryData(aiKeys.recording(id), updated),
  });
}

type SaveRecordingVars = { recordingId: string } & RecordingSaveIn;

/**
 * Leva as partes escolhidas para a biblioteca da matéria, uma vez só por matéria (409 ao repetir). As notas
 * só aparecem na matéria depois que a lista de materiais é relida.
 */
export function useSaveRecording() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ recordingId, subject_id, parts }: SaveRecordingVars) =>
      api<GenerationSaved>(`/recordings/${enc(recordingId)}/save`, { method: "POST", body: { subject_id, parts } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["materials"] });
      void queryClient.invalidateQueries({ queryKey: ["flashcards"] });
    },
  });
}

/**
 * Tenta de novo o que falhou. Gasta cota outra vez (a transcrição pronta é reaproveitada e não cobra
 * minutos). A resposta já traz o novo estado, e o `useRecording` volta a reler sozinho.
 */
export function useRetryRecording() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<RecordingDetail>(`/recordings/${enc(id)}/retry`, { method: "POST" }),
    onSuccess: (updated, id) => {
      queryClient.setQueryData(aiKeys.recording(id), updated);
      queryClient.removeQueries({ queryKey: aiKeys.transcript(id) });
      void queryClient.invalidateQueries({ queryKey: aiKeys.recordings });
      void queryClient.invalidateQueries({ queryKey: aiKeys.usage });
    },
  });
}

/** Muda o título ou a retenção. O prazo de exclusão continua contado a partir do envio do áudio. */
export function useUpdateRecording(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: RecordingPatch) =>
      api<RecordingDetail>(`/recordings/${enc(id)}`, { method: "PATCH", body: patch }),
    onSuccess: (updated) => {
      queryClient.setQueryData(aiKeys.recording(id), updated);
      void queryClient.invalidateQueries({ queryKey: aiKeys.recordings });
    },
  });
}
