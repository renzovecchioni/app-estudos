import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";

import { ApiError, api } from "./client";
import { readItem, retryTransient, socialKeys } from "./social";
import type {
  ChannelIn,
  ChannelMembershipOut,
  ChannelMembersOut,
  ChannelOut,
  ChannelPatch,
  CommunityDetail,
  CommunityIn,
  CommunityOut,
  CommunityPage,
  CommunityPatch,
  InvitationOut,
  JoinRequestOut,
  MemberPage,
  MembershipOut,
  MessageIn,
  MessageOut,
  MessagePage,
  PendingInvitationPage,
  PersonOut,
  ReactionCode,
  ReactionsOut,
  Role,
  SentInvitationOut,
} from "./types";

export type CommunityScope = "mine" | "discover";

/**
 * Todas as chaves começam por "communities". As de UMA comunidade ficam debaixo de `community(id)`:
 * invalidar essa chave alcança todas; só o detalhe exige `exact`.
 */
export const communityKeys = {
  /** Prefixo de todas as listas de comunidades. */
  lists: ["communities", "list"] as const,
  list: (scope: CommunityScope, q = "") => ["communities", "list", scope, q] as const,
  community: (id: string) => ["communities", "community", id] as const,
  channels: (id: string) => ["communities", "community", id, "channels"] as const,
  members: (id: string) => ["communities", "community", id, "members"] as const,
  requests: (id: string) => ["communities", "community", id, "requests"] as const,
  bans: (id: string) => ["communities", "community", id, "bans"] as const,
  /** Convites pendentes que a comunidade enviou. */
  sentInvitations: (id: string) => ["communities", "community", id, "sent-invitations"] as const,
  /** Convites que eu recebi. */
  invitations: ["communities", "invitations"] as const,
  channelMembers: (channelId?: string) =>
    channelId
      ? (["communities", "channel-members", channelId] as const)
      : (["communities", "channel-members"] as const),
  messages: (channelId: string) => ["communities", "messages", channelId] as const,
};

const enc = encodeURIComponent;
const communityPath = (id: string) => `/communities/${enc(id)}`;
const channelPath = (id: string) => `/channels/${enc(id)}`;

// --- leitura -----------------------------------------------------------------------------------

const SEARCH_MAX = 80; // acima disso a API responde 422

/**
 * `mine`: as minhas (`items`) e os meus pedidos de entrada (`pending`), numa página só. `discover`:
 * públicas em que não estou, filtradas por `q`; o *debounce* da digitação é de quem chama.
 */
export function useCommunities(scope: CommunityScope, q = "", { enabled = true } = {}) {
  const term = scope === "discover" ? q.trim().slice(0, SEARCH_MAX) : "";
  return useInfiniteQuery({
    queryKey: communityKeys.list(scope, term),
    queryFn: ({ pageParam, signal }) =>
      api<CommunityPage>(
        `/communities?scope=${scope}${term ? `&q=${enc(term)}` : ""}${pageParam ? `&cursor=${enc(pageParam)}` : ""}`,
        { signal },
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled,
    retry: retryTransient,
  });
}

/** O 404 vence o cache: quem perdeu o acesso não continua vendo o dado antigo. */
export const useCommunity = (id: string) =>
  useQuery({
    queryKey: communityKeys.community(id),
    queryFn: ({ client, queryKey }) => readItem<CommunityDetail>(client, queryKey, communityPath(id)),
    enabled: id !== "",
    retry: retryTransient,
  });

const useList = <T>(queryKey: QueryKey, path: string, enabled: boolean) =>
  useQuery({ queryKey, queryFn: () => api<T>(path), enabled, retry: retryTransient });

/** Só os canais que eu leio. */
export const useChannels = (id: string) =>
  useList<ChannelOut[]>(communityKeys.channels(id), `${communityPath(id)}/channels`, id !== "");

export const useMembers = (id: string) =>
  useInfiniteQuery({
    queryKey: communityKeys.members(id),
    queryFn: ({ pageParam }) =>
      api<MemberPage>(`${communityPath(id)}/members${pageParam ? `?cursor=${enc(pageParam)}` : ""}`),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: id !== "",
    retry: retryTransient,
  });

/** Pedidos de entrada: só moderador e admin (para os outros a API responde 403). */
export const useRequests = (id: string, { enabled = true } = {}) =>
  useList<JoinRequestOut[]>(communityKeys.requests(id), `${communityPath(id)}/requests`, enabled && id !== "");

/** Banidos: restrito a quem administra. */
export const useBans = (id: string, { enabled = true } = {}) =>
  useList<PersonOut[]>(communityKeys.bans(id), `${communityPath(id)}/bans`, enabled && id !== "");

/** Convites pendentes que eu recebi. */
export const useInvitations = () => useList<InvitationOut[]>(communityKeys.invitations, "/invitations", true);

/** Convites sem resposta que a comunidade enviou: só moderador e admin. */
export const useSentInvitations = (id: string) =>
  useInfiniteQuery({
    queryKey: communityKeys.sentInvitations(id),
    queryFn: ({ pageParam }) =>
      api<PendingInvitationPage>(
        `${communityPath(id)}/invitations${pageParam ? `?cursor=${enc(pageParam)}` : ""}`,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: id !== "",
    retry: retryTransient,
  });

export const useChannelMembers = (channelId: string, { enabled = true } = {}) =>
  useList<ChannelMembersOut>(
    communityKeys.channelMembers(channelId),
    `${channelPath(channelId)}/members`,
    enabled && channelId !== "",
  );

// --- mensagens: a lista e a releitura do tempo real ------------------------------------------------

type MessagePages = InfiniteData<MessagePage, string | null>;

const messagesPath = (channelId: string, cursor: string | null = null) =>
  `${channelPath(channelId)}/messages${cursor ? `?cursor=${enc(cursor)}` : ""}`;

/**
 * Mensagens do canal, da mais nova à mais antiga; a página seguinte traz as mais antigas. O 404 vence
 * o cache, como em `useCommunity`.
 */
export const useMessages = (channelId: string) =>
  useInfiniteQuery({
    queryKey: communityKeys.messages(channelId),
    queryFn: ({ client, queryKey, pageParam }) =>
      readItem<MessagePage>(client, queryKey, messagesPath(channelId, pageParam)),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: channelId !== "",
    retry: retryTransient,
  });

/** As mensagens das páginas, sem repetir `id` (uma página pode trazer de novo o que já veio). */
export function flattenMessages(data: MessagePages | undefined): MessageOut[] {
  const byId = new Map<string, MessageOut>();
  for (const m of data?.pages.flatMap((p) => p.items) ?? []) if (!byId.has(m.id)) byId.set(m.id, m);
  return [...byId.values()];
}

export const cachedMessages = (client: QueryClient, channelId: string): MessageOut[] =>
  flattenMessages(client.getQueryData<MessagePages>(communityKeys.messages(channelId)));

/**
 * Troca o começo da lista pela primeira página recém-lida e conserva as mensagens mais antigas que
 * a última dela. Se essa última não estava na lista, as duas partes podem não se encostar: recomeça
 * da página nova em vez de esconder um buraco. As antigas ficam numa página só, senão cada mensagem
 * nova criaria mais uma.
 */
function mergeFirstPage(old: MessagePages | undefined, first: MessagePage): MessagePages {
  const fresh: MessagePages = { pages: [first], pageParams: [null] };
  const last = first.items[first.items.length - 1];
  if (!old || !last || !first.next_cursor) return fresh;
  const items = old.pages.flatMap((p) => p.items);
  const at = items.findIndex((m) => m.id === last.id);
  const older = at < 0 ? [] : items.slice(at + 1);
  if (older.length === 0) return fresh;
  const next_cursor = old.pages[old.pages.length - 1].next_cursor;
  return { pages: [first, { items: older, next_cursor }], pageParams: [null, first.next_cursor] };
}

/** Espera a leitura em curso (carga ou paginação): ao terminar ela gravaria por cima da nossa. */
async function settled(client: QueryClient, queryKey: QueryKey) {
  for (;;) {
    const query = client.getQueryCache().find({ queryKey, exact: true });
    if (query?.state.fetchStatus !== "fetching" || !query.promise) return;
    await query.promise.catch(() => {}); // o erro dela é mostrado por quem a pediu
  }
}

type ReactionTap = { code: ReactionCode; on: boolean };

const reactionKey = (messageId: string) => ["communities", "reaction", messageId];
const reactionsOf = ({ reactions, my_reactions }: ReactionsOut): ReactionsOut => ({ reactions, my_reactions });

/** Liga ou desliga a MINHA reação; se já está no estado pedido, nada muda. */
function withMyReaction(m: ReactionsOut, code: ReactionCode, on: boolean): ReactionsOut {
  if (m.my_reactions.includes(code) === on) return m;
  const { [code]: count = 0, ...others } = m.reactions;
  const next = count + (on ? 1 : -1);
  return {
    reactions: next > 0 ? { ...others, [code]: next } : others,
    my_reactions: on ? [...m.my_reactions, code] : m.my_reactions.filter((c) => c !== code),
  };
}

const withTaps = (m: ReactionsOut, taps: ReactionTap[]) =>
  taps.reduce((state, { code, on }) => withMyReaction(state, code, on), reactionsOf(m));

/** Os toques sem resposta numa mensagem, na ordem (o primeiro é o que está em voo). */
const pendingTaps = (client: QueryClient, messageId: string) =>
  client
    .getMutationCache()
    .findAll({ mutationKey: reactionKey(messageId), exact: true, status: "pending" })
    .map((m) => m.state.variables as ReactionTap);

/** Por mensagem, as reações que o servidor confirmou por último, e em que ordem (`at`). */
type Confirmed = Map<string, { reactions: ReactionsOut; at: number }>;
const confirmedByClient = new WeakMap<QueryClient, Confirmed>();
let confirmations = 0;

function confirmedReactions(client: QueryClient): Confirmed {
  const found = confirmedByClient.get(client) ?? new Map();
  confirmedByClient.set(client, found);
  return found;
}

/**
 * As mensagens de uma leitura começada quando havia `since` confirmações: a reação confirmada depois
 * disso vence a resposta, que pode ser de antes dela, e os toques em voo continuam valendo.
 */
function keepMyReactions(client: QueryClient, items: MessageOut[], since: number): MessageOut[] {
  const confirmed = confirmedReactions(client);
  return items.map((m) => {
    const state = confirmed.get(m.id);
    if (!state) return m;
    if (state.at <= since) confirmed.set(m.id, { reactions: reactionsOf(m), at: state.at });
    return { ...m, ...withTaps(state.at > since ? state.reactions : m, pendingTaps(client, m.id)) };
  });
}

/** Relê só a primeira página do canal e a junta à lista em cache. Lança o erro da API. */
export async function refreshMessages(client: QueryClient, channelId: string, signal: AbortSignal) {
  const queryKey = communityKeys.messages(channelId);
  const before = new Set(cachedMessages(client, channelId).map((m) => m.id));
  const since = confirmations;
  const page = await api<MessagePage>(messagesPath(channelId), { signal });
  await settled(client, queryKey);
  if (signal.aborted) return;
  const first = { ...page, items: keepMyReactions(client, page.items, since) };
  client.setQueryData<MessagePages>(queryKey, (old) => {
    // O que entrou na lista durante esta leitura e é mais novo que ela (a mensagem que acabei de
    // enviar): a resposta é de antes e não pode apagá-lo.
    const read = new Set(first.items.map((m) => m.id));
    const newest = first.items.length ? Date.parse(first.items[0].created_at) : -Infinity;
    const arrived = flattenMessages(old).filter(
      (m) => !before.has(m.id) && !read.has(m.id) && Date.parse(m.created_at) > newest,
    );
    return mergeFirstPage(old, arrived.length ? { ...first, items: [...arrived, ...first.items] } : first);
  });
}

/**
 * Perdi a leitura do canal: as mensagens saem do cache e a comunidade dele é relida. O canal não diz
 * de qual comunidade é, então ela é achada pelo cache; se nenhuma o lista, valem todas.
 */
export function forgetChannel(client: QueryClient, channelId: string) {
  client.removeQueries({ queryKey: communityKeys.messages(channelId) });
  client.removeQueries({ queryKey: communityKeys.channelMembers(channelId) });
  const prefix = ["communities", "community"];
  const lists = (data: unknown) => {
    const channels = Array.isArray(data) ? data : (data as Partial<CommunityDetail> | undefined)?.channels;
    return !!channels?.some((c: { id?: string }) => c.id === channelId);
  };
  const owners = client
    .getQueryCache()
    .findAll({ queryKey: prefix })
    .filter((q) => lists(q.state.data))
    .map((q) => communityKeys.community(String(q.queryKey[2])));
  invalidate(client, communityKeys.lists, ...(owners.length ? owners : [prefix]));
}

// --- escrita: cada mutação invalida só o que ela muda ------------------------------------------------

const invalidate = (client: QueryClient, ...keys: QueryKey[]) =>
  Promise.all(keys.map((queryKey) => client.invalidateQueries({ queryKey })));

/** Só o detalhe, sem membros, pedidos nem canais. */
const invalidateDetail = (client: QueryClient, id: string) =>
  client.invalidateQueries({ queryKey: communityKeys.community(id), exact: true });

export function useCreateCommunity() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: CommunityIn) => api<CommunityOut>("/communities", { method: "POST", body }),
    onSuccess: () => invalidate(client, communityKeys.list("mine")),
  });
}

export function useUpdateCommunity() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ communityId, body }: { communityId: string; body: CommunityPatch }) =>
      api<CommunityOut>(communityPath(communityId), { method: "PATCH", body }),
    onSuccess: (_data, { communityId }) =>
      Promise.all([invalidate(client, communityKeys.lists), invalidateDetail(client, communityId)]),
  });
}

/**
 * Canais da comunidade que o cache conhece (do detalhe e da lista de canais). O canal não diz de qual
 * comunidade é, então é por aqui que se acha o que esquecer; leia ANTES de remover essas consultas.
 */
function cachedChannelIds(client: QueryClient, communityId: string): string[] {
  const idsOf = (data: unknown) => (Array.isArray(data) ? data : []).map((c: { id?: string }) => c.id);
  const detail = client.getQueryData<Partial<CommunityDetail>>(communityKeys.community(communityId));
  const listed = client.getQueryData<ChannelOut[]>(communityKeys.channels(communityId));
  return [...new Set([...idsOf(detail?.channels), ...idsOf(listed)])].filter(
    (id): id is string => typeof id === "string",
  );
}

/** Mensagens e lista de membros dos canais: quem perdeu a comunidade não deve ver isso de novo do cache. */
function forgetChannelsOf(client: QueryClient, channelIds: string[]) {
  for (const channelId of channelIds) {
    client.removeQueries({ queryKey: communityKeys.messages(channelId) });
    client.removeQueries({ queryKey: communityKeys.channelMembers(channelId) });
  }
}

/** Entrar, sair e apagar mudam de onde vêm os posts do feed "Seguindo" (ADR 0009). */
const invalidateMine = (client: QueryClient, ...more: QueryKey[]) =>
  invalidate(client, communityKeys.lists, socialKeys.feed("following"), ...more);

/**
 * NÃO espera as releituras: a tela da comunidade pode estar montada e uma releitura que dê 404 a
 * desmontaria, perdendo o `onSuccess` de quem chamou (a mesma razão de `useLeave`).
 */
export function useDeleteCommunity() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (communityId: string) => api<void>(communityPath(communityId), { method: "DELETE" }),
    onSuccess: (_data, communityId) => {
      forgetChannelsOf(client, cachedChannelIds(client, communityId));
      client.removeQueries({ queryKey: communityKeys.community(communityId) });
      void invalidateMine(client);
    },
  });
}

/** Entra, ou pede para entrar: `status` da resposta diz qual (`active` ou `pending`). */
export function useJoin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (communityId: string) =>
      api<MembershipOut>(`${communityPath(communityId)}/join`, { method: "POST" }),
    // Um convite pendente para a mesma comunidade deixa de valer.
    onSuccess: (_data, communityId) =>
      invalidateMine(client, communityKeys.community(communityId), communityKeys.invitations),
  });
}

/**
 * Sai, ou cancela o pedido de entrada. NÃO espera as releituras: a de uma privada dá 404 e desmonta
 * a tela, e o `onSuccess` de quem chamou se perderia.
 */
export function useLeave() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (communityId: string) =>
      api<MembershipOut>(`${communityPath(communityId)}/membership`, { method: "DELETE" }),
    onSuccess: (_data, communityId) => {
      forgetChannelsOf(client, cachedChannelIds(client, communityId));
      void invalidateMine(client, communityKeys.community(communityId));
    },
  });
}

type PersonInCommunity = { communityId: string; userId: string };

/** Muda quem é membro: a lista de membros e a contagem, que aparece no detalhe e nas minhas. */
const invalidateMembers = (client: QueryClient, communityId: string, ...more: QueryKey[]) =>
  Promise.all([
    invalidate(client, communityKeys.members(communityId), communityKeys.list("mine"), ...more),
    invalidateDetail(client, communityId),
  ]);

export function useAnswerRequest() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ communityId, userId, accept }: PersonInCommunity & { accept: boolean }) =>
      api<MembershipOut>(`${communityPath(communityId)}/requests/${enc(userId)}`, {
        method: "PUT",
        body: { accept },
      }),
    // Aceito, entra um membro; recusado, só sai da fila.
    onSuccess: (_data, { communityId, accept }) =>
      accept ? invalidateMembers(client, communityId) : undefined,
    // Também no erro: 404 diz que outro moderador já respondeu e a fila precisa ser relida.
    onSettled: (_data, _error, { communityId }) => invalidate(client, communityKeys.requests(communityId)),
  });
}

export function useChangeRole() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ communityId, userId, role }: PersonInCommunity & { role: Role }) =>
      api<MembershipOut>(`${communityPath(communityId)}/members/${enc(userId)}/role`, {
        method: "PUT",
        body: { role },
      }),
    onSuccess: (_data, { communityId }) => invalidate(client, communityKeys.members(communityId)),
  });
}

/** Quem é removido ou banido sai também dos canais privados. */
export function useRemoveMember() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ communityId, userId }: PersonInCommunity) =>
      api<MembershipOut>(`${communityPath(communityId)}/members/${enc(userId)}`, { method: "DELETE" }),
    onSuccess: (_data, { communityId }) =>
      invalidateMembers(client, communityId, communityKeys.channelMembers()),
  });
}

/** Vale para membro e para quem pediu para entrar. */
export function useBan() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ communityId, userId }: PersonInCommunity) =>
      api<MembershipOut>(`${communityPath(communityId)}/bans/${enc(userId)}`, { method: "PUT" }),
    onSuccess: (_data, { communityId }) =>
      invalidateMembers(
        client,
        communityId,
        communityKeys.bans(communityId),
        communityKeys.requests(communityId),
        communityKeys.channelMembers(),
      ),
  });
}

/** A pessoa volta a ser visitante (não a membro). */
export function useUnban() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ communityId, userId }: PersonInCommunity) =>
      api<MembershipOut>(`${communityPath(communityId)}/bans/${enc(userId)}`, { method: "DELETE" }),
    onSuccess: (_data, { communityId }) => invalidate(client, communityKeys.bans(communityId)),
  });
}

/**
 * O erro chega como a API o mandou. Quem não pode ser convidado dá um 404 genérico ("Comunidade nao
 * encontrada"): a tela mostra o próprio texto.
 */
export function useInvite() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ communityId, username }: { communityId: string; username: string }) =>
      api<SentInvitationOut>(`${communityPath(communityId)}/invitations`, {
        method: "POST",
        body: { username },
      }),
    onSuccess: (_data, { communityId }) => invalidate(client, communityKeys.sentInvitations(communityId)),
  });
}

/** Cancela um convite sem resposta: o que eu fiz ou, para o administrador, qualquer um. */
export function useRevokeInvitation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ invitationId }: { communityId: string; invitationId: string }) =>
      api<void>(`/invitations/${enc(invitationId)}`, { method: "DELETE" }),
    // Também no erro: 404 diz que o convite da lista já foi respondido ou cancelado.
    onSettled: (_data, _error, { communityId }) =>
      invalidate(client, communityKeys.sentInvitations(communityId)),
  });
}

export function useRespondInvitation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ invitationId, accept }: { invitationId: string; communityId: string; accept: boolean }) =>
      api<MembershipOut>(`/invitations/${enc(invitationId)}`, { method: "PUT", body: { accept } }),
    // Entrar numa pública muda o feed "Seguindo" (ele inclui posts das comunidades em que estou).
    onSuccess: (_data, { communityId, accept }) =>
      accept
        ? invalidate(
            client,
            communityKeys.lists,
            communityKeys.community(communityId),
            socialKeys.feed("following"),
          )
        : undefined,
    // Também no erro: 404 e 409 dizem que o convite da lista não vale mais.
    onSettled: () => invalidate(client, communityKeys.invitations),
  });
}

/** O detalhe da comunidade também traz os canais. */
const invalidateChannels = (client: QueryClient, communityId: string) =>
  Promise.all([
    invalidate(client, communityKeys.channels(communityId)),
    invalidateDetail(client, communityId),
  ]);

export function useCreateChannel() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ communityId, body }: { communityId: string; body: ChannelIn }) =>
      api<ChannelOut>(`${communityPath(communityId)}/channels`, { method: "POST", body }),
    onSuccess: (_data, { communityId }) => invalidateChannels(client, communityId),
  });
}

type ChannelInCommunity = { communityId: string; channelId: string };

export function useUpdateChannel() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ channelId, body }: ChannelInCommunity & { body: ChannelPatch }) =>
      api<ChannelOut>(channelPath(channelId), { method: "PATCH", body }),
    // Trocar a visibilidade cria ou desfaz a lista de membros do canal.
    onSuccess: (_data, { communityId, channelId }) =>
      Promise.all([
        invalidateChannels(client, communityId),
        invalidate(client, communityKeys.channelMembers(channelId)),
      ]),
  });
}

export function useDeleteChannel() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ channelId }: ChannelInCommunity) =>
      api<void>(channelPath(channelId), { method: "DELETE" }),
    onSuccess: (_data, { communityId, channelId }) => {
      client.removeQueries({ queryKey: communityKeys.messages(channelId) });
      client.removeQueries({ queryKey: communityKeys.channelMembers(channelId) });
      return invalidateChannels(client, communityId);
    },
  });
}

/**
 * Envia e põe a mensagem do servidor no começo da lista. `mutateAsync` só termina depois disso: quem
 * mostra a versão otimista pode tirá-la sem deixar buraco. A API não tem chave de idempotência.
 */
export function useSendMessage({ communityId, channelId }: ChannelInCommunity) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: MessageIn) => api<MessageOut>(messagesPath(channelId), { method: "POST", body }),
    onSuccess: async (message) => {
      const queryKey = communityKeys.messages(channelId);
      await settled(client, queryKey);
      client.setQueryData<MessagePages>(queryKey, (old) => {
        if (!old || flattenMessages(old).some((m) => m.id === message.id)) return old;
        const [first, ...rest] = old.pages;
        return { ...old, pages: [{ ...first, items: [message, ...first.items] }, ...rest] };
      });
    },
    // Perdi a escrita (ou a comunidade): o detalhe relido troca o campo pelo motivo.
    onError: (error) => {
      if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
        void invalidateDetail(client, communityId);
      }
    },
  });
}

const patchReactions = (
  client: QueryClient,
  channelId: string,
  messageId: string,
  patch: (m: ReactionsOut) => ReactionsOut,
) =>
  client.setQueryData<MessagePages>(communityKeys.messages(channelId), (old) =>
    old && {
      ...old,
      pages: old.pages.map((page) => ({
        ...page,
        items: page.items.map((m) => (m.id === messageId ? { ...m, ...patch(m) } : m)),
      })),
    },
  );

/**
 * Minha reação numa mensagem. `on` é o estado desejado; `toggle` o inverte a partir do estado atual,
 * não do que a tela desenhou. Muda na hora; os pedidos de uma mensagem vão um por vez e, quando cada
 * um termina, a lista mostra o último estado confirmado mais os toques que ainda estão na fila.
 */
export function useReaction(channelId: string, messageId: string) {
  const client = useQueryClient();
  const confirmed = confirmedReactions(client);

  const show = (done?: ReactionTap) => {
    const state = confirmed.get(messageId);
    if (!state) return;
    const taps = pendingTaps(client, messageId).filter((tap) => tap !== done);
    patchReactions(client, channelId, messageId, () => withTaps(state.reactions, taps));
  };
  /** Uma página antiga que termine de carregar grava por cima do que mudou enquanto carregava. */
  const finish = async (tap: ReactionTap) => {
    await settled(client, communityKeys.messages(channelId));
    show(tap);
  };

  const mutation = useMutation({
    mutationKey: reactionKey(messageId),
    scope: { id: reactionKey(messageId).join("/") },
    mutationFn: ({ code, on }: ReactionTap) =>
      api<ReactionsOut>(`/messages/${enc(messageId)}/reactions/${code}`, { method: on ? "PUT" : "DELETE" }),
    onMutate: (tap) => {
      // Fila vazia antes deste toque: o que está na lista é o que o servidor confirmou.
      if (pendingTaps(client, messageId)[0] === tap) {
        const message = cachedMessages(client, channelId).find((m) => m.id === messageId);
        if (message) confirmed.set(messageId, { reactions: reactionsOf(message), at: confirmations });
        else confirmed.delete(messageId);
      }
      show();
    },
    onSuccess: (reactions, tap) => {
      confirmed.set(messageId, { reactions, at: (confirmations += 1) });
      return finish(tap);
    },
    onError: (_error, tap) => finish(tap),
  });

  const toggle = (code: ReactionCode) => {
    const queued = pendingTaps(client, messageId).filter((tap) => tap.code === code);
    const message = cachedMessages(client, channelId).find((m) => m.id === messageId);
    const on = queued.length ? queued[queued.length - 1].on : !!message?.my_reactions.includes(code);
    mutation.mutate({ code, on: !on });
  };
  return { ...mutation, toggle };
}

/**
 * Tira mensagens da lista sem esperar a releitura; quem as citava passa a mostrar o alvo indisponível,
 * como a API faria. Repete depois da leitura em curso, que pode ser de antes e trazê-las de volta.
 */
export async function dropMessages(client: QueryClient, channelId: string, gone: (m: MessageOut) => boolean) {
  const queryKey = communityKeys.messages(channelId);
  const ids = new Set(cachedMessages(client, channelId).filter(gone).map((m) => m.id));
  const drop = () =>
    client.setQueryData<MessagePages>(queryKey, (old) =>
      old && {
        ...old,
        pages: old.pages.map((page) => ({
          ...page,
          items: page.items
            .filter((m) => !ids.has(m.id))
            .map((m) =>
              m.reply_to && "id" in m.reply_to && ids.has(m.reply_to.id)
                ? { ...m, reply_to: { unavailable: true as const } }
                : m,
            ),
        })),
      },
    );
  drop();
  await settled(client, queryKey);
  drop();
}

/** Apaga uma mensagem (minha, ou qualquer uma para quem modera). */
export function useDeleteMessage(channelId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (messageId: string) => api<void>(`/messages/${enc(messageId)}`, { method: "DELETE" }),
    onSuccess: (_data, messageId) => void dropMessages(client, channelId, (m) => m.id === messageId),
    // Já não existe, ou perdi o canal: a lista relida diz qual.
    onError: (error) => {
      if (error instanceof ApiError && error.status === 404) {
        void invalidate(client, communityKeys.messages(channelId));
      }
    },
  });
}

/**
 * Põe (`inChannel: true`) ou tira uma pessoa de um canal privado. Quem tira a si mesmo (um moderador)
 * deixa de ler o canal: a lista de canais e o detalhe da comunidade também mudam.
 */
export function useChannelMember() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      channelId,
      userId,
      inChannel,
    }: ChannelInCommunity & { userId: string; inChannel: boolean }) =>
      api<ChannelMembershipOut>(`${channelPath(channelId)}/members/${enc(userId)}`, {
        method: inChannel ? "PUT" : "DELETE",
      }),
    onSuccess: (_data, { communityId, inChannel }) => (inChannel ? undefined : invalidateChannels(client, communityId)),
    // Também no erro: 404 diz que a lista do canal já mudou por outro lado.
    onSettled: (_data, _error, { channelId }) => invalidate(client, communityKeys.channelMembers(channelId)),
  });
}
