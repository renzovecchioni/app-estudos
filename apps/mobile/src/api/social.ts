import {
  keepPreviousData,
  useInfiniteQuery,
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { useFocusEffect } from "expo-router";
import { useCallback } from "react";

import { useDebouncedValue } from "@/lib/useDebouncedValue";

import { ApiError, absoluteUrl, api } from "./client";
import type {
  AnswerOut,
  CommentMark,
  CommentOut,
  CommentPage,
  FeedPage,
  FeedTab,
  FileLink,
  FollowState,
  Material,
  PersonOut,
  PostIn,
  PostOut,
  PostPage,
  PublicProfile,
  ReportIn,
  ReportReceived,
  SearchOut,
  SearchType,
} from "./types";

/** Todas as chaves da Rede começam por "social": o que não é dela nunca é tocado. */
export const socialKeys = {
  all: ["social"] as const,
  /** Sem `tab`, é o prefixo dos dois feeds. */
  feed: (tab?: FeedTab) => (tab ? (["social", "feed", tab] as const) : (["social", "feed"] as const)),
  post: (id: string) => ["social", "post", id] as const,
  comments: (postId: string) => ["social", "comments", postId] as const,
  profile: (username: string) => ["social", "profile", username] as const,
  profilePosts: (username: string) => ["social", "profile-posts", username] as const,
  saved: ["social", "saved"] as const,
  followRequests: ["social", "follow-requests"] as const,
  blocks: ["social", "blocks"] as const,
  search: (type: SearchType, q: string) => ["social", "search", type, q] as const,
  fileUrl: (fileId: string) => ["social", "file-url", fileId] as const,
};

/** Erro 4xx é resposta da regra (404, 403, 429...): repetir não muda nada e ainda gasta o limite. */
export const retryTransient = (count: number, error: Error) =>
  count < 1 && !(error instanceof ApiError && error.status >= 400 && error.status < 500);

const enc = encodeURIComponent;

/**
 * Leitura de UM item (post, perfil). No 404 o servidor diz que ele não é mais visível (apagado,
 * oculto, bloqueio, perfil privado): o dado guardado sai do cache, senão a tela, ou uma releitura
 * que falhe por outro motivo, voltaria a mostrar o conteúdo antigo.
 */
export async function readItem<T>(client: QueryClient, queryKey: QueryKey, path: string): Promise<T> {
  try {
    return await api<T>(path);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      client
        .getQueryCache()
        .find({ queryKey, exact: true })
        ?.setState({ data: undefined, dataUpdatedAt: 0, status: "pending" });
    }
    throw error;
  }
}

// --- mensagens de erro -------------------------------------------------------------------------

export type SocialErrorContext = "save-to-subject";

const GENERIC_DETAIL = /^Erro \d+$/; // a mensagem que o cliente inventa quando a API não manda texto

/** Mensagem em português para mostrar ao usuário. O texto do servidor vale em 403/429/422. */
export function socialErrorMessage(error: unknown, context?: SocialErrorContext): string {
  if (!(error instanceof ApiError)) return "Não foi possível concluir. Tente de novo.";
  if (error.network) return "Sem conexão com a internet. Verifique e tente de novo.";
  const server = GENERIC_DETAIL.test(error.message) ? null : error.message;
  switch (error.status) {
    case 403:
      return server ?? "Você não tem permissão para fazer isso.";
    case 404:
      return "Isto não está mais disponível.";
    case 409:
      // Comunidades e Rede escrevem sem acento ("nesta materia"); a resposta da IA, com ("nesta matéria").
      if (context === "save-to-subject" && /nesta mat[eé]ria/i.test(error.message)) {
        return "Já salvo nesta matéria";
      }
      return server ?? "Isso já foi feito.";
    case 422:
      if (/imagem invalida/i.test(error.message)) return "Imagem inválida. Use PNG, JPEG ou WebP.";
      return server ?? "Confira os dados e tente de novo.";
    case 429:
      return server ?? "Muitas ações em pouco tempo. Aguarde um instante e tente de novo.";
    case 503:
      return context === "save-to-subject"
        ? "Não foi possível copiar agora. Tente de novo em instantes."
        : "O servidor não conseguiu responder agora. Tente de novo em instantes.";
    default:
      return "Não foi possível concluir. Tente de novo.";
  }
}

// --- leitura -----------------------------------------------------------------------------------

/**
 * `following` pagina por `cursor` (`next_cursor`); `for_you` por `page` (`next_page`, 0 a 4).
 * Cada aba tem a sua chave: trocar de aba não mistura as listas.
 */
export function useFeed(tab: FeedTab) {
  return useInfiniteQuery({
    queryKey: socialKeys.feed(tab),
    queryFn: ({ pageParam }) =>
      api<FeedPage>(
        tab === "following"
          ? `/feed?tab=following${pageParam ? `&cursor=${enc(String(pageParam))}` : ""}`
          : `/feed?tab=for_you&page=${pageParam}`,
      ),
    initialPageParam: tab === "following" ? (null as string | number | null) : 0,
    getNextPageParam: (last): string | number | undefined =>
      (tab === "following" ? last.next_cursor : last.next_page) ?? undefined,
    retry: retryTransient,
  });
}

export const usePost = (id: string) =>
  useQuery({
    queryKey: socialKeys.post(id),
    queryFn: ({ client, queryKey }) => readItem<PostOut>(client, queryKey, `/posts/${enc(id)}`),
    enabled: id !== "",
    retry: retryTransient,
  });

/** Comentários de topo (cada um com as respostas), do mais antigo ao mais novo. */
export const useComments = (postId: string) =>
  useInfiniteQuery({
    queryKey: socialKeys.comments(postId),
    queryFn: ({ pageParam }) =>
      api<CommentPage>(
        `/posts/${enc(postId)}/comments${pageParam ? `?cursor=${enc(pageParam)}` : ""}`,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: postId !== "",
    retry: retryTransient,
  });

export const useProfile = (username: string) =>
  useQuery({
    queryKey: socialKeys.profile(username),
    queryFn: ({ client, queryKey }) => readItem<PublicProfile>(client, queryKey, `/profiles/${enc(username)}`),
    enabled: username !== "",
    retry: retryTransient,
  });

export const useProfilePosts = (username: string) =>
  useInfiniteQuery({
    queryKey: socialKeys.profilePosts(username),
    queryFn: ({ pageParam }) =>
      api<PostPage>(`/profiles/${enc(username)}/posts${pageParam ? `?cursor=${enc(pageParam)}` : ""}`),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: username !== "",
    retry: retryTransient,
  });

/** Lista "Salvos" (marcador, não a biblioteca das matérias). */
export const useSavedPosts = () =>
  useInfiniteQuery({
    queryKey: socialKeys.saved,
    queryFn: ({ pageParam }) =>
      api<PostPage>(`/saved-posts${pageParam ? `?cursor=${enc(pageParam)}` : ""}`),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    retry: retryTransient,
  });

/**
 * Pedidos de seguir pendentes. Relida toda vez que a tela volta ao foco (trocar de aba, voltar de
 * outra tela), sem polling: o app não tem como saber de um pedido novo enquanto fica parado.
 * Na montagem o foco e a consulta se juntam (`cancelRefetch: false`): uma só chamada.
 */
export function useFollowRequests() {
  const query = useQuery({
    queryKey: socialKeys.followRequests,
    queryFn: () => api<PersonOut[]>("/follow-requests"),
    retry: retryTransient,
  });
  const { refetch } = query;
  useFocusEffect(
    useCallback(() => {
      void refetch({ cancelRefetch: false });
    }, [refetch]),
  );
  return query;
}

export const useBlocks = () =>
  useQuery({
    queryKey: socialKeys.blocks,
    queryFn: () => api<PersonOut[]>("/blocks"),
    retry: retryTransient,
  });

const SEARCH_DEBOUNCE_MS = 400;
const SEARCH_MIN = 2; // a API também exige 2 a 80 caracteres depois do strip
const SEARCH_MAX = 80;

/**
 * Só consulta com 2 a 80 caracteres (depois do strip), 400 ms depois da última tecla: a API
 * limita a busca a 30 por minuto e `type=all` faz várias consultas. Mantém o resultado anterior
 * enquanto o novo chega e cancela a requisição velha (o `signal` do TanStack Query). Devolve também
 * `term`, o termo já debounced, para a tela saber quando o resultado ainda é de uma busca anterior.
 */
export function useSearch(q: string, type: SearchType = "all") {
  const typed = q.trim();
  const term = useDebouncedValue(typed, SEARCH_DEBOUNCE_MS);
  // Apagar o texto desliga a busca na hora, sem esperar o debounce.
  const enabled = typed.length >= SEARCH_MIN && term.length >= SEARCH_MIN && term.length <= SEARCH_MAX;
  const searched = typed.length >= SEARCH_MIN ? term : "";
  const query = useQuery({
    queryKey: socialKeys.search(type, searched),
    queryFn: ({ signal }) => api<SearchOut>(`/search?q=${enc(term)}&type=${type}`, { signal }),
    enabled,
    placeholderData: enabled ? keepPreviousData : undefined,
    retry: retryTransient,
  });
  // `term` é o termo já debounced que a consulta usa; a tela compara com o que está digitado
  // (mesmo `trim`) para saber que ainda não é a resposta da busca atual.
  return { ...query, term };
}

const FILE_URL_STALE_MS = 4 * 60 * 1000; // o link assinado vence em 5 min

/** URL assinada e absoluta de um arquivo (foto de perfil, anexo). Guardada por 4 minutos. */
export const useFileUrl = (fileId: string | null | undefined) =>
  useQuery({
    queryKey: socialKeys.fileUrl(fileId ?? ""),
    queryFn: async () => absoluteUrl((await api<FileLink>(`/files/${enc(fileId!)}/link`)).path),
    enabled: !!fileId,
    staleTime: FILE_URL_STALE_MS,
    // Não guarda sem uso além do `staleTime`. A proteção contra URL vencida vem do `staleTime`
    // (relê ao montar) e da falha por URL nos componentes; isto só evita lixo no cache.
    gcTime: FILE_URL_STALE_MS,
    retry: retryTransient,
  });

// --- cache: aplicar uma mudança a um post onde quer que ele esteja ---------------------------------

type PostPatch = (post: PostOut) => PostOut;

const isPost = (v: unknown): v is PostOut =>
  !!v && typeof v === "object" && "support_count" in v && "author" in v && "kind" in v;

/** Mesma lista (mesma referência) quando nada mudou: o cache não notifica à toa. */
function mapSame<T>(list: T[], fn: (item: T) => T): T[] {
  const next = list.map(fn);
  return next.every((item, i) => item === list[i]) ? list : next;
}

function patchPosts(data: unknown, id: string, fn: PostPatch): unknown {
  if (isPost(data)) return data.id === id ? fn(data) : data;
  if (!data || typeof data !== "object") return data;
  const d = data as Record<string, unknown>;
  for (const field of ["pages", "items", "posts"] as const) {
    const list = d[field];
    if (Array.isArray(list)) {
      const next = mapSame(list, (item) => patchPosts(item, id, fn));
      if (next !== list) return { ...d, [field]: next };
    }
  }
  return data;
}

/** Consultas que guardam posts: detalhe, feeds, perfil, salvos e busca. */
const POST_HOLDERS = new Set(["feed", "post", "profile-posts", "saved", "search"]);
type Keyed = { queryKey: readonly unknown[] };
const inSocial = (q: Keyed) => q.queryKey[0] === "social";
const holdsPosts = (q: Keyed) => inSocial(q) && POST_HOLDERS.has(String(q.queryKey[1]));

function patchCachedPost(queryClient: QueryClient, id: string, fn: PostPatch) {
  queryClient.setQueriesData(
    { predicate: holdsPosts },
    (old: unknown) => patchPosts(old, id, fn),
  );
}

/** Idempotente: aplicar o mesmo estado duas vezes não conta duas vezes. */
const withSupport = (on: boolean): PostPatch => (p) =>
  p.supported_by_me === on
    ? p
    : { ...p, supported_by_me: on, support_count: Math.max(0, p.support_count + (on ? 1 : -1)) };
const withSaved = (on: boolean): PostPatch => (p) => (p.saved_by_me === on ? p : { ...p, saved_by_me: on });
const withComments = (delta: number): PostPatch => (p) => ({
  ...p,
  comment_count: Math.max(0, p.comment_count + delta),
});

/** Marca como velho tudo da Rede que depende de quem eu vejo (menos as URLs de arquivo). */
const invalidateVisibility = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({
    predicate: (q) => inSocial(q) && q.queryKey[1] !== "file-url",
  });

/** Nas Comunidades, o bloqueio muda as mensagens e as listas de pessoas (chaves em `communityKeys`). */
const invalidateBlockedInCommunities = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({
    predicate: ({ queryKey: [root, kind, , part] }) =>
      root === "communities" && (kind === "messages" || kind === "channel-members" || part === "members"),
  });

// --- escrita -----------------------------------------------------------------------------------

/** Repetir o mesmo `client_id` devolve a publicação já criada, sem criar outra. */
export function useCreatePost() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: PostIn) => api<PostOut>("/posts", { method: "POST", body }),
    onSuccess: (created) => {
      const username = created.author.username;
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: socialKeys.feed() }),
        username ? queryClient.invalidateQueries({ queryKey: socialKeys.profilePosts(username) }) : null,
        username ? queryClient.invalidateQueries({ queryKey: socialKeys.profile(username) }) : null,
      ]);
    },
  });
}

export function useDeletePost() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (postId: string) => api<void>(`/posts/${enc(postId)}`, { method: "DELETE" }),
    onSuccess: (_data, postId) => {
      queryClient.removeQueries({ queryKey: socialKeys.post(postId) });
      queryClient.removeQueries({ queryKey: socialKeys.comments(postId) });
      return Promise.all(
        [
          socialKeys.feed(),
          ["social", "profile-posts"],
          ["social", "profile"],
          socialKeys.saved,
        ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
    },
  });
}

/** Leituras de posts que valem reconciliar com o servidor (a busca fica com o patch: tem limite). */
const reconcilable = (q: Keyed) => holdsPosts(q) && q.queryKey[1] !== "search";

/**
 * Paginação em andamento AGORA (`fetchNextPage`/`fetchPreviousPage`): nunca é cancelada por um
 * toque. O TanStack não limpa `fetchMeta` quando o fetch termina, então `fetchMore` sozinho
 * continuaria "verdadeiro" num feed que já paginou e está ocioso; só vale com fetch em curso.
 */
const isPaging = (q: { state: { fetchStatus: string; fetchMeta: unknown } }) =>
  q.state.fetchStatus !== "idle" &&
  !!(q.state.fetchMeta as { fetchMore?: unknown } | null)?.fetchMore;

/**
 * Apoiar/salvar mudam o cartão na hora. Com toques sobrepostos o patch inverso sozinho pode
 * errar (ligar falha, desligar falha...), então quando a ÚLTIMA mutação em andamento do mesmo
 * post termina tudo o que guarda posts é relido e o servidor decide o estado final.
 *
 * Uma releitura já em voo foi enviada ANTES deste toque: se terminasse depois, apagaria o patch.
 * Por isso cada toque descarta as releituras em voo (menos paginação) e a releitura final parte
 * do estado posterior ao toque.
 */
function useToggleMutation<V extends { postId: string }>(
  mutationKey: readonly unknown[],
  mutationFn: (v: V) => Promise<void>,
  patch: (v: V, undo: boolean) => PostPatch,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey,
    mutationFn,
    onMutate: async (v) => {
      // Só leituras que o `onSettled` relê (a busca fica de fora) e que não estão paginando.
      await queryClient.cancelQueries({ predicate: (q) => reconcilable(q) && !isPaging(q) });
      patchCachedPost(queryClient, v.postId, patch(v, false));
    },
    onError: (_error, v) => patchCachedPost(queryClient, v.postId, patch(v, true)),
    onSettled: (_data, _error, v) => {
      const pending = queryClient.isMutating({
        mutationKey,
        predicate: (m) => (m.state.variables as V | undefined)?.postId === v.postId,
      });
      // Esta ainda conta como em andamento aqui: 1 = é a última do post.
      if (pending > 1) return;
      // Sem `await`: o toque termina na hora, a releitura segue em segundo plano.
      void queryClient.invalidateQueries({ predicate: (q) => reconcilable(q) && !isPaging(q) });
      // Paginação em voo não é cancelada, mas ao terminar ela grava as páginas antigas que
      // capturou ANTES do toque (apagando o patch) e zera `isInvalidated`: por isso cada uma é
      // relida quando acabar (já sem fetchMore, a releitura normal vale).
      for (const q of queryClient.getQueryCache().findAll({
        predicate: (c) => reconcilable(c) && isPaging(c),
      })) {
        void q.promise
          ?.catch(() => {}) // paginação que falha não muda nada aqui; a tela mostra o erro dela
          .then(() => queryClient.invalidateQueries({ queryKey: q.queryKey, exact: true }));
      }
    },
  });
}

/** `supported` é o estado desejado (true = apoiar). O cartão muda na hora e volta se falhar. */
export const useToggleSupport = () =>
  useToggleMutation<{ postId: string; supported: boolean }>(
    ["social", "toggle-support"],
    ({ postId, supported }) =>
      api<void>(`/posts/${enc(postId)}/support`, { method: supported ? "PUT" : "DELETE" }),
    (v, undo) => withSupport(undo ? !v.supported : v.supported),
  );

/** Marcador "Salvos" (não é a cópia para a matéria). `saved` é o estado desejado. */
export const useToggleSaved = () =>
  useToggleMutation<{ postId: string; saved: boolean }>(
    ["social", "toggle-saved"],
    ({ postId, saved }) =>
      api<void>(`/posts/${enc(postId)}/saved`, { method: saved ? "PUT" : "DELETE" }),
    (v, undo) => withSaved(undo ? !v.saved : v.saved),
  );

/** A primeira resposta vale para sempre: o gabarito chega junto e entra no post em cache. */
export function useAnswerPost() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ postId, choiceIndex }: { postId: string; choiceIndex: number }) =>
      api<AnswerOut>(`/posts/${enc(postId)}/answer`, {
        method: "POST",
        body: { choice_index: choiceIndex },
      }),
    onSuccess: (out, { postId, choiceIndex }) => {
      patchCachedPost(queryClient, postId, (p) =>
        p.question
          ? {
              ...p,
              answer_count: p.answer_count + (p.question.my_answer_index === null ? 1 : 0),
              question: {
                ...p.question,
                my_answer_index: p.question.my_answer_index ?? choiceIndex,
                correct_index: out.correct_index,
                explanation: out.explanation,
              },
            }
          : p,
      );
      // Se já havia resposta (outro aparelho), a do servidor vale: o detalhe é relido.
      return queryClient.invalidateQueries({ queryKey: socialKeys.post(postId) });
    },
  });
}

export function useCreateComment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ postId, body, parentId }: { postId: string; body: string; parentId?: string }) =>
      api<CommentOut>(`/posts/${enc(postId)}/comments`, {
        method: "POST",
        body: parentId ? { body, parent_id: parentId } : { body },
      }),
    onSuccess: (_data, { postId }) => {
      patchCachedPost(queryClient, postId, withComments(1));
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: socialKeys.comments(postId) }),
        queryClient.invalidateQueries({ queryKey: socialKeys.post(postId) }),
      ]);
    },
  });
}

export function useDeleteComment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ commentId }: { postId: string; commentId: string }) =>
      api<void>(`/comments/${enc(commentId)}`, { method: "DELETE" }),
    onSuccess: (_data, { postId }) => {
      patchCachedPost(queryClient, postId, withComments(-1));
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: socialKeys.comments(postId) }),
        queryClient.invalidateQueries({ queryKey: socialKeys.post(postId) }),
      ]);
    },
  });
}

/** Dúvida: só o autor do post marca. `mark: null` limpa; aceitar uma tira a marca da anterior. */
export function useMarkComment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ commentId, mark }: { postId: string; commentId: string; mark: CommentMark | null }) =>
      api<CommentOut>(`/comments/${enc(commentId)}/mark`, { method: "PUT", body: { mark } }),
    onSuccess: (_data, { postId }) =>
      queryClient.invalidateQueries({ queryKey: socialKeys.comments(postId) }),
  });
}

/** Seguir e deixar de seguir mexem no perfil visto e no feed "Seguindo". */
function useFollowMutation(method: "PUT" | "DELETE") {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (username: string) =>
      api<FollowState | undefined>(`/profiles/${enc(username)}/follow`, { method }),
    onSuccess: (_data, username) =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: socialKeys.profile(username) }),
        queryClient.invalidateQueries({ queryKey: socialKeys.feed("following") }),
      ]),
  });
}
export const useFollow = () => useFollowMutation("PUT");
export const useUnfollow = () => useFollowMutation("DELETE");

export function useRespondFollowRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, accept }: { userId: string; accept: boolean }) =>
      api<void>(`/follow-requests/${enc(userId)}/${accept ? "accept" : "reject"}`, { method: "POST" }),
    // Aceitar muda a contagem de seguidores do meu perfil (que não sei qual chave é): todos os perfis.
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: socialKeys.followRequests }),
        queryClient.invalidateQueries({ queryKey: ["social", "profile"] }),
      ]),
  });
}

const BLOCK_KEY = ["social", "block"] as const;

/**
 * Bloquear muda o que aparece em quase tudo na Rede. NÃO espera as releituras: a do post (ou perfil)
 * bloqueado dá 404 e desmonta o painel, e o `onSuccess` de quem chamou (fechar, sair) se perderia.
 */
export function useBlock() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: BLOCK_KEY,
    mutationFn: (userId: string) => api<void>(`/blocks/${enc(userId)}`, { method: "PUT" }),
    onSuccess: () => {
      void invalidateVisibility(queryClient);
      void invalidateBlockedInCommunities(queryClient);
    },
  });
}

/** Há um bloqueio em andamento: a folha que o mostra não pode fechar no meio. */
export const useIsBlocking = () => useIsMutating({ mutationKey: BLOCK_KEY }) > 0;

export function useUnblock() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => api<void>(`/blocks/${enc(userId)}`, { method: "DELETE" }),
    onSuccess: () =>
      Promise.all([invalidateVisibility(queryClient), invalidateBlockedInCommunities(queryClient)]),
  });
}

/** `status: "received"` = denúncia registrada (a moderação é humana e fora do app). */
export const useReport = () =>
  useMutation({
    mutationFn: (body: ReportIn) => api<ReportReceived>("/reports", { method: "POST", body }),
  });

type SaveToSubjectVars = { subjectId: string } & ({ postId: string } | { messageId: string } | { aiMessageId: string });

/**
 * Copia o post, a mensagem de canal ou a resposta do Tutor (`aiMessageId`) para a biblioteca da matéria
 * (um material por anexo, ou uma nota; a resposta da IA vira uma nota com o selo de IA).
 */
export function useSaveToSubject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: SaveToSubjectVars) => {
      const item =
        "postId" in v
          ? `/posts/${enc(v.postId)}`
          : "aiMessageId" in v
            ? `/ai/messages/${enc(v.aiMessageId)}`
            : `/messages/${enc(v.messageId)}`;
      return api<Material[]>(`${item}/save-to-subject`, {
        method: "POST",
        body: { subject_id: v.subjectId },
      });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["materials"] }),
  });
}
