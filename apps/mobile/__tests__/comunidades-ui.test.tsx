import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, renderHook, screen, waitFor } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { StyleSheet } from "react-native";

import { ApiError, api } from "@/api/client";
import {
  communityKeys,
  useAnswerRequest,
  useBan,
  useBans,
  useChangeRole,
  useChannelMember,
  useCommunities,
  useCommunity,
  useCreateChannel,
  useCreateCommunity,
  useDeleteChannel,
  useDeleteCommunity,
  useInvite,
  useJoin,
  useLeave,
  useMembers,
  useRemoveMember,
  useRespondInvitation,
  useRevokeInvitation,
  useUnban,
  useUpdateChannel,
  useUpdateCommunity,
} from "@/api/communities";
import type { CommunityOut, InvitationOut, Me, MemberOut } from "@/api/types";
import { ChannelRow } from "@/features/comunidades/ChannelRow";
import { CommunityCard } from "@/features/comunidades/CommunityCard";
import { InvitationRow } from "@/features/comunidades/InvitationRow";
import { MemberRow } from "@/features/comunidades/MemberRow";
import { RestrictedGroupNotice } from "@/features/comunidades/RestrictedGroupNotice";
import * as routes from "@/features/comunidades/routes";
import { canCreatePublicCommunity, canDiscover, canSendImage } from "@/lib/participation";
import { darkColors, lightColors } from "@/ui/theme";

import { renderScreen, router } from "./helpers/render";

jest.mock("expo-router", () => ({ useRouter: () => require("./helpers/render").router }));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;
const SCRIPT = "<script>alert(1)</script>";

const community = (over: Partial<CommunityOut> = {}): CommunityOut => ({
  id: "k1",
  name: "ENEM 2027",
  description: "Estudo diário",
  category: "enem",
  visibility: "public",
  join_policy: "open",
  image_file_id: null,
  member_count: 12,
  my_role: "admin",
  my_status: "active",
  ...over,
});
const member = (over: Partial<MemberOut> = {}): MemberOut => ({
  id: "u2",
  username: "bia",
  display_name: "Bia Lima",
  avatar_file_id: null,
  role: "moderator",
  joined_at: "2026-12-20T10:00:00Z",
  ...over,
});
const invitation = (over: Partial<InvitationOut> = {}): InvitationOut => ({
  id: "i1",
  community_id: "k1",
  community_name: "Grupo da Ana",
  inviter_username: "ana",
  created_at: "2026-12-20T10:00:00Z",
  ...over,
});
const me = (over: Partial<Me> = {}): Me => ({
  id: "u1",
  email: "ana@x.com",
  birth_date: "2000-01-01",
  username: "ana",
  display_name: "Ana",
  bio: null,
  timezone: "America/Sao_Paulo",
  profile_visibility: "public",
  avatar_file_id: null,
  interests: [],
  is_restricted_minor: false,
  ...over,
});
const adult = me();
const minor = me({ birth_date: "2012-01-01", is_restricted_minor: true });
const noBirth = me({ birth_date: null, is_restricted_minor: true });
const noUsername = me({ username: null });

beforeEach(() => {
  apiMock.mockReset();
  router.push.mockReset();
});

// --- participação ------------------------------------------------------------------------------

test("participação: quem cria pública, descobre e envia imagem", () => {
  const table: [Me, boolean, boolean][] = [
    // quem, participa (cria pública e descobre), envia imagem
    [adult, true, true],
    [minor, false, false],
    [noBirth, false, false],
    [noUsername, false, true],
  ];
  for (const [who, participates, image] of table) {
    expect(canCreatePublicCommunity(who)).toBe(participates);
    expect(canDiscover(who)).toBe(participates);
    expect(canSendImage(who)).toBe(image);
  }
});

// --- componentes ----------------------------------------------------------------------------------

test("CommunityCard mostra nome, categoria, selo, papel e membros em texto, e abre", async () => {
  const onOpen = jest.fn();
  await renderScreen(<CommunityCard community={community()} onOpen={onOpen} />);
  for (const text of ["ENEM 2027", "ENEM", "Pública", "Administrador", "12 membros"]) {
    expect(screen.getByText(text)).toBeTruthy();
  }
  await fireEvent.press(
    screen.getByRole("button", { name: "Abrir comunidade ENEM 2027. ENEM, Pública, Administrador, 12 membros" }),
  );
  expect(onOpen).toHaveBeenCalledTimes(1);
});

test("CommunityCard privada, sem papel e com pedido enviado", async () => {
  await renderScreen(
    <>
      <CommunityCard
        community={community({ visibility: "private", my_role: "member", member_count: 1 })}
        onOpen={() => {}}
      />
      <CommunityCard community={community({ my_role: null, my_status: "pending" })} onOpen={() => {}} />
    </>,
  );
  expect(screen.getByText("Privada")).toBeTruthy();
  expect(screen.getByText("Membro")).toBeTruthy();
  expect(screen.getByText("1 membro")).toBeTruthy();
  expect(screen.getByText("Pedido enviado")).toBeTruthy();
});

test("HTML do usuário aparece como texto em todos os componentes", async () => {
  await renderScreen(
    <>
      <CommunityCard community={community({ name: `${SCRIPT}1` })} onOpen={() => {}} />
      <ChannelRow
        channel={{ id: "c1", name: `${SCRIPT}2`, topic: `${SCRIPT}3`, visibility: "public" }}
        onOpen={() => {}}
      />
      <MemberRow member={member({ display_name: `${SCRIPT}4` })} />
      <InvitationRow
        invitation={invitation({ community_name: `${SCRIPT}5` })}
        onAccept={() => {}}
        onDecline={() => {}}
      />
    </>,
  );
  for (const n of [1, 3, 4, 5]) expect(screen.getByText(`${SCRIPT}${n}`)).toBeTruthy();
  expect(screen.getByText(`# ${SCRIPT}2`)).toBeTruthy();
});

test("ChannelRow diz em texto se o canal é privado e abre", async () => {
  const onOpen = jest.fn();
  await renderScreen(
    <ChannelRow channel={{ id: "c1", name: "Monitores", topic: "Avisos", visibility: "private" }} onOpen={onOpen} />,
  );
  expect(screen.getByText("# Monitores")).toBeTruthy();
  expect(screen.getByText("Avisos")).toBeTruthy();
  expect(screen.getByText("Privado")).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "Abrir canal Monitores, privado. Avisos" }));
  expect(onOpen).toHaveBeenCalledTimes(1);
});

test("MemberRow mostra nome, @usuário e papel, também sem nome ou sem usuário", async () => {
  await renderScreen(
    <>
      <MemberRow member={member()} />
      <MemberRow member={member({ id: "u3", display_name: null, username: "caio", role: "member" })} />
      <MemberRow member={member({ id: "u4", display_name: null, username: null, role: "admin" })} />
    </>,
  );
  expect(screen.getByText("Bia Lima")).toBeTruthy();
  expect(screen.getByText("@bia")).toBeTruthy();
  expect(screen.getByText("Moderador")).toBeTruthy();
  expect(screen.getAllByText("@caio")).toHaveLength(1);
  expect(screen.getByText("Usuário")).toBeTruthy();
});

test("InvitationRow aceita e recusa, e trava os botões enquanto responde", async () => {
  const onAccept = jest.fn();
  const onDecline = jest.fn();
  const row = (busy: boolean) => (
    <InvitationRow invitation={invitation()} onAccept={onAccept} onDecline={onDecline} busy={busy} />
  );
  await renderScreen(row(false));
  expect(screen.getByText("Convite de @ana")).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "Aceitar convite para Grupo da Ana" }));
  await fireEvent.press(screen.getByRole("button", { name: "Recusar convite para Grupo da Ana" }));
  expect(onAccept).toHaveBeenCalledTimes(1);
  expect(onDecline).toHaveBeenCalledTimes(1);

  await screen.unmount();
  await renderScreen(row(true));
  expect(screen.getByRole("button", { name: "Aceitar convite para Grupo da Ana" })).toBeDisabled();
});

test.each([
  ["light", lightColors],
  ["dark", darkColors],
] as const)("tema %s: texto do cartão usa a cor do tema e o do selo, a do pastel", async (scheme, colors) => {
  await renderScreen(<CommunityCard community={community()} onOpen={() => {}} />, { scheme });
  const color = (text: string) => StyleSheet.flatten(screen.getByText(text).props.style).color;
  expect(color("ENEM 2027")).toBe(colors.ink);
  expect(color("Pública")).toBe(colors.onPastel);
});

// --- aviso -----------------------------------------------------------------------------------------

const showNotice = (who: Me) => {
  apiMock.mockImplementation(async () => who);
  return renderScreen(<RestrictedGroupNotice />);
};

test("aviso: menor só tem comunidade privada, sem imagem, e sem botão que não resolve nada", async () => {
  await showNotice(minor);
  const text = await screen.findByText(/privadas/);
  expect(text).toHaveTextContent(/convite/);
  expect(text).toHaveTextContent(/imagens/);
  expect(screen.queryByRole("button")).toBeNull();
});

test("aviso: sem data de nascimento diz o que falta e leva ao perfil", async () => {
  await showNotice(noBirth);
  expect(await screen.findByText(/data de nascimento/)).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "Editar perfil" }));
  expect(router.push).toHaveBeenCalledWith("/voce/editar-perfil");
});

test("aviso: adulto sem nome de usuário não ouve que não pode enviar imagem", async () => {
  await showNotice(noUsername);
  const text = await screen.findByText(/nome de usuário/);
  expect(text).not.toHaveTextContent(/imagens/);
});

test("aviso some para adulto com nome de usuário", async () => {
  await showNotice(adult);
  await waitFor(() => expect(apiMock).toHaveBeenCalled());
  await act(async () => {});
  expect(screen.queryByText(/comunidades/)).toBeNull();
});

// --- rotas -------------------------------------------------------------------------------------------

test("rotas das comunidades, com o id codificado", () => {
  expect(routes.communitiesHref()).toBe("/comunidades");
  expect(routes.newCommunityHref()).toBe("/comunidades/nova");
  expect(routes.invitationsHref()).toBe("/comunidades/convites");
  expect(routes.discoverHref()).toBe("/comunidades/descobrir");
  expect(routes.communityHref("a/b")).toBe("/comunidades/a%2Fb");
  expect(routes.channelHref("k1", "c1")).toBe("/comunidades/k1/canal/c1");
  expect(routes.membersHref("k1")).toBe("/comunidades/k1/membros");
  expect(routes.adminHref("k1")).toBe("/comunidades/k1/configurar");
});

// --- hooks --------------------------------------------------------------------------------------------

const clients: QueryClient[] = [];
afterEach(() => clients.splice(0).forEach((c) => c.clear()));

async function setup<T>(hook: () => T) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } },
  });
  clients.push(client);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, ...(await renderHook(hook, { wrapper })) };
}
const urls = () => apiMock.mock.calls.map(([p]) => String(p));

test("useCommunities: mine numa chamada; discover com busca codificada e cursor", async () => {
  apiMock.mockResolvedValue({ items: [community()], pending: [], next_cursor: null });
  const mine = await setup(() => useCommunities("mine"));
  await waitFor(() => expect(mine.result.current.isSuccess).toBe(true));
  expect(urls()).toEqual(["/communities?scope=mine"]);
  expect(mine.result.current.hasNextPage).toBe(false);

  apiMock.mockReset().mockResolvedValueOnce({ items: [], pending: [], next_cursor: "c+1" });
  const found = await setup(() => useCommunities("discover", "  50% & cia "));
  await waitFor(() => expect(found.result.current.hasNextPage).toBe(true));
  apiMock.mockResolvedValueOnce({ items: [], pending: [], next_cursor: null });
  await act(async () => void (await found.result.current.fetchNextPage()));
  const base = `/communities?scope=discover&q=${encodeURIComponent("50% & cia")}`;
  expect(urls()).toEqual([base, `${base}&cursor=c%2B1`]);
});

test("useCommunity: o 404 vence o dado em cache", async () => {
  apiMock.mockResolvedValueOnce({ ...community(), channels: [] });
  const { result } = await setup(() => useCommunity("k1"));
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  apiMock.mockRejectedValueOnce(new ApiError(404, "Comunidade nao encontrada"));
  await act(async () => void (await result.current.refetch()));
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
});

test("useMembers pagina; useBans lê os banidos", async () => {
  apiMock.mockResolvedValue({ items: [member()], next_cursor: "n" });
  const { result } = await setup(() => useMembers("k1"));
  await waitFor(() => expect(result.current.hasNextPage).toBe(true));
  await act(async () => void (await result.current.fetchNextPage()));
  expect(urls()).toEqual(["/communities/k1/members", "/communities/k1/members?cursor=n"]);
  apiMock.mockReset().mockResolvedValue([]);
  const bans = await setup(() => useBans("k1"));
  await waitFor(() => expect(bans.result.current.isSuccess).toBe(true));
  expect(urls()).toEqual(["/communities/k1/bans"]);
});

const K = communityKeys;
/** Tudo que a tela pode ter em cache, inclusive de outra comunidade e fora de Comunidades. */
const CACHE = {
  mine: K.list("mine"),
  discover: K.list("discover", "x"),
  k1: K.community("k1"),
  channels: K.channels("k1"),
  members: K.members("k1"),
  requests: K.requests("k1"),
  bans: K.bans("k1"),
  sent: K.sentInvitations("k1"),
  invitations: K.invitations,
  channelMembers: K.channelMembers("c1"),
  messages: K.messages("c1"),
  k2: K.community("k2"),
  k2members: K.members("k2"),
  materials: ["materials"],
  social: ["social", "feed"],
  following: ["social", "feed", "following"],
} as const;
type CacheName = keyof typeof CACHE;

type AnyMutation = { mutateAsync: (v: never) => Promise<unknown> };
const cases: [string, () => AnyMutation, unknown, [string, string, unknown?], CacheName[]][] = [
  [
    "criar",
    useCreateCommunity,
    { name: "Grupo", category: "enem", visibility: "private" },
    ["POST", "/communities", { name: "Grupo", category: "enem", visibility: "private" }],
    ["mine"],
  ],
  [
    "editar",
    useUpdateCommunity,
    { communityId: "k1", body: { name: "Novo" } },
    ["PATCH", "/communities/k1", { name: "Novo" }],
    ["mine", "discover", "k1"],
  ],
  [
    "entrar",
    useJoin,
    "k1",
    ["POST", "/communities/k1/join"],
    ["mine", "discover", "k1", "channels", "members", "requests", "bans", "sent", "invitations", "following"],
  ],
  [
    "sair",
    useLeave,
    "k1",
    ["DELETE", "/communities/k1/membership"],
    ["mine", "discover", "k1", "channels", "members", "requests", "bans", "sent", "following"],
  ],
  [
    "aceitar pedido",
    useAnswerRequest,
    { communityId: "k1", userId: "u2", accept: true },
    ["PUT", "/communities/k1/requests/u2", { accept: true }],
    ["mine", "k1", "members", "requests"],
  ],
  [
    "recusar pedido",
    useAnswerRequest,
    { communityId: "k1", userId: "u2", accept: false },
    ["PUT", "/communities/k1/requests/u2", { accept: false }],
    ["requests"],
  ],
  [
    "mudar papel",
    useChangeRole,
    { communityId: "k1", userId: "u2", role: "moderator" },
    ["PUT", "/communities/k1/members/u2/role", { role: "moderator" }],
    ["members"],
  ],
  [
    "remover",
    useRemoveMember,
    { communityId: "k1", userId: "u2" },
    ["DELETE", "/communities/k1/members/u2"],
    ["mine", "k1", "members", "channelMembers"],
  ],
  [
    "banir",
    useBan,
    { communityId: "k1", userId: "u2" },
    ["PUT", "/communities/k1/bans/u2"],
    ["mine", "k1", "members", "requests", "bans", "channelMembers"],
  ],
  [
    "desbanir",
    useUnban,
    { communityId: "k1", userId: "u2" },
    ["DELETE", "/communities/k1/bans/u2"],
    ["bans"],
  ],
  [
    "convidar",
    useInvite,
    { communityId: "k1", username: "bia" },
    ["POST", "/communities/k1/invitations", { username: "bia" }],
    ["sent"],
  ],
  [
    "revogar convite",
    useRevokeInvitation,
    { communityId: "k1", invitationId: "i1" },
    ["DELETE", "/invitations/i1"],
    ["sent"],
  ],
  [
    "aceitar convite",
    useRespondInvitation,
    { invitationId: "i1", communityId: "k1", accept: true },
    ["PUT", "/invitations/i1", { accept: true }],
    ["mine", "discover", "k1", "channels", "members", "requests", "bans", "sent", "invitations", "following"],
  ],
  [
    "recusar convite",
    useRespondInvitation,
    { invitationId: "i1", communityId: "k1", accept: false },
    ["PUT", "/invitations/i1", { accept: false }],
    ["invitations"],
  ],
  [
    "criar canal",
    useCreateChannel,
    { communityId: "k1", body: { name: "Aviso", visibility: "private", member_ids: [] } },
    ["POST", "/communities/k1/channels", { name: "Aviso", visibility: "private", member_ids: [] }],
    ["k1", "channels"],
  ],
  [
    "editar canal",
    useUpdateChannel,
    { communityId: "k1", channelId: "c1", body: { topic: null } },
    ["PATCH", "/channels/c1", { topic: null }],
    ["k1", "channels", "channelMembers"],
  ],
  [
    "pôr no canal",
    useChannelMember,
    { communityId: "k1", channelId: "c1", userId: "u2", inChannel: true },
    ["PUT", "/channels/c1/members/u2"],
    ["channelMembers"],
  ],
  [
    "tirar do canal",
    useChannelMember,
    { communityId: "k1", channelId: "c1", userId: "u2", inChannel: false },
    ["DELETE", "/channels/c1/members/u2"],
    // Quem se tira do canal pode deixar de lê-lo: os canais e o detalhe também mudam.
    ["channelMembers", "channels", "k1"],
  ],
];

test.each(cases)("%s: rota certa e invalida só o que muda", async (_name, hook, vars, call, changed) => {
  apiMock.mockResolvedValue({});
  const { result, client } = await setup(hook);
  for (const key of Object.values(CACHE)) client.setQueryData(key, {});
  await act(async () => void (await result.current.mutateAsync(vars as never)));

  const [method, path, body] = call;
  expect(apiMock.mock.calls).toEqual([[path, body === undefined ? { method } : { method, body }]]);
  const invalidated = (Object.keys(CACHE) as CacheName[]).filter(
    (name) => client.getQueryState(CACHE[name])!.isInvalidated,
  );
  expect(invalidated.sort()).toEqual([...changed].sort());
});

test("apagar comunidade tira do cache só o que é dela e relê as listas e o feed Seguindo", async () => {
  apiMock.mockResolvedValue(undefined);
  const { result, client } = await setup(() => useDeleteCommunity());
  for (const key of Object.values(CACHE)) client.setQueryData(key, {});
  await act(async () => void (await result.current.mutateAsync("k1")));
  expect(apiMock).toHaveBeenCalledWith("/communities/k1", { method: "DELETE" });
  expect(client.getQueryState(CACHE.k1)).toBeUndefined();
  expect(client.getQueryState(CACHE.members)).toBeUndefined();
  expect(client.getQueryState(CACHE.mine)!.isInvalidated).toBe(true);
  expect(client.getQueryState(CACHE.following)!.isInvalidated).toBe(true);
  expect(client.getQueryState(CACHE.social)!.isInvalidated).toBe(false);
  expect(client.getQueryState(CACHE.k2)!.isInvalidated).toBe(false);
});

/** Cache de duas comunidades: k1 tem os canais c1 e c2; k2 tem c9. */
function seedChannels(client: QueryClient) {
  client.setQueryData(K.community("k1"), { channels: [{ id: "c1" }] });
  client.setQueryData(K.channels("k1"), [{ id: "c1" }, { id: "c2" }]);
  client.setQueryData(K.community("k2"), { channels: [{ id: "c9" }] });
  for (const id of ["c1", "c2", "c9"]) {
    client.setQueryData(K.messages(id), { pages: [], pageParams: [] });
    client.setQueryData(K.channelMembers(id), { items: [], public: true });
  }
}
const cachedChannels = (client: QueryClient) =>
  ["c1", "c2", "c9"].filter(
    (id) => client.getQueryState(K.messages(id)) || client.getQueryState(K.channelMembers(id)),
  );

test.each([
  ["sair", useLeave],
  ["apagar a comunidade", useDeleteCommunity],
])("%s: as mensagens e os membros dos canais dela saem do cache, os de outra comunidade ficam", async (_n, hook) => {
  apiMock.mockResolvedValue({});
  const { result, client } = await setup(hook as () => AnyMutation);
  seedChannels(client);
  await act(async () => void (await result.current.mutateAsync("k1" as never)));
  expect(cachedChannels(client)).toEqual(["c9"]);
});

test.each([
  ["sair", useLeave],
  ["apagar a comunidade", useDeleteCommunity],
])("%s não espera as releituras (a de uma privada daria 404 e desmontaria a tela)", async (_n, hook) => {
  apiMock.mockResolvedValue({});
  const { result, client } = await setup(hook as () => AnyMutation);
  client.setQueryData(K.list("mine"), {});
  // A releitura nunca termina: se o `onSuccess` a esperasse, a mutação não resolveria.
  const refetch = jest.spyOn(client, "invalidateQueries").mockReturnValue(new Promise(() => {}));
  let resolved = false;
  await act(async () => {
    await result.current.mutateAsync("k1" as never);
    resolved = true;
  });
  expect(resolved).toBe(true);
  expect(refetch).toHaveBeenCalled();
});

test("apagar canal tira as mensagens dele do cache e relê os canais", async () => {
  apiMock.mockResolvedValue(undefined);
  const { result, client } = await setup(() => useDeleteChannel());
  for (const key of Object.values(CACHE)) client.setQueryData(key, {});
  await act(async () => void (await result.current.mutateAsync({ communityId: "k1", channelId: "c1" })));
  expect(apiMock).toHaveBeenCalledWith("/channels/c1", { method: "DELETE" });
  expect(client.getQueryState(CACHE.messages)).toBeUndefined();
  expect(client.getQueryState(CACHE.channelMembers)).toBeUndefined();
  expect(client.getQueryState(CACHE.channels)!.isInvalidated).toBe(true);
  expect(client.getQueryState(CACHE.k2)!.isInvalidated).toBe(false);
});

test("convidar expõe o erro da API como veio, para a tela escolher o texto", async () => {
  const error = new ApiError(404, "Comunidade nao encontrada");
  apiMock.mockRejectedValue(error);
  const { result } = await setup(() => useInvite());
  await expect(
    act(async () => void (await result.current.mutateAsync({ communityId: "k1", username: "x" }))),
  ).rejects.toBe(error);
});

test("pedido que já não vale (404) também sai da lista, sem mexer nos membros", async () => {
  apiMock.mockRejectedValue(new ApiError(404, "Pedido nao encontrado"));
  const { result, client } = await setup(() => useAnswerRequest());
  client.setQueryData(K.requests("k1"), []);
  client.setQueryData(K.members("k1"), {});
  client.setQueryData(K.list("mine"), {});
  await act(async () => {
    await result.current.mutateAsync({ communityId: "k1", userId: "u5", accept: true }).catch(() => {});
  });
  expect(client.getQueryState(K.requests("k1"))!.isInvalidated).toBe(true);
  expect(client.getQueryState(K.members("k1"))!.isInvalidated).toBe(false);
  expect(client.getQueryState(K.list("mine"))!.isInvalidated).toBe(false);
});

test("pôr ou tirar de canal que já mudou (404) relê a lista de membros do canal", async () => {
  apiMock.mockRejectedValue(new ApiError(404, "Membro nao encontrado"));
  const { result, client } = await setup(() => useChannelMember());
  client.setQueryData(K.channelMembers("c1"), {});
  client.setQueryData(K.channels("k1"), {});
  await act(async () => {
    await result.current
      .mutateAsync({ communityId: "k1", channelId: "c1", userId: "u2", inChannel: false })
      .catch(() => {});
  });
  expect(client.getQueryState(K.channelMembers("c1"))!.isInvalidated).toBe(true);
  expect(client.getQueryState(K.channels("k1"))!.isInvalidated).toBe(false);
});

test("convite que já não vale (404/409) também sai da lista", async () => {
  apiMock.mockRejectedValue(new ApiError(409, "Este convite ja foi respondido"));
  const { result, client } = await setup(() => useRespondInvitation());
  client.setQueryData(K.invitations, []);
  client.setQueryData(K.list("mine"), {});
  await act(async () => {
    await result.current.mutateAsync({ invitationId: "i1", communityId: "k1", accept: true }).catch(() => {});
  });
  expect(client.getQueryState(K.invitations)!.isInvalidated).toBe(true);
  expect(client.getQueryState(K.list("mine"))!.isInvalidated).toBe(false);
});
