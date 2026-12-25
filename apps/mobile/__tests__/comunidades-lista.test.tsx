import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";

import ComunidadesScreen from "@/app/(tabs)/comunidades/index";
import ConvitesScreen from "@/app/(tabs)/comunidades/convites";
import NovaScreen from "@/app/(tabs)/comunidades/nova";
import { ApiError, api } from "@/api/client";
import type { CommunityIn, CommunityOut, InvitationOut, Me } from "@/api/types";
import { communityHref, discoverHref, invitationsHref, newCommunityHref } from "@/features/comunidades/routes";
import * as upload from "@/lib/upload";
import { darkColors } from "@/ui/theme";

import { focusScreen, renderScreen } from "./helpers/render";

const mockRouter = { replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useFocusEffect: (effect: () => void) => require("./helpers/render").useFocusEffect(effect),
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));
jest.mock("@/lib/upload", () => ({ ...jest.requireActual("@/lib/upload"), pickImage: jest.fn(), pickPdf: jest.fn() }));

const apiMock = api as jest.Mock;
const pickImage = upload.pickImage as jest.Mock;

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
const noUsername = me({ username: null });

const community = (over: Partial<CommunityOut> = {}): CommunityOut => ({
  id: "k1",
  name: "ENEM 2027",
  description: null,
  category: "enem",
  visibility: "public",
  join_policy: "open",
  image_file_id: null,
  member_count: 12,
  my_role: "member",
  my_status: "active",
  ...over,
});
const invitation = (over: Partial<InvitationOut> = {}): InvitationOut => ({
  id: "i1",
  community_id: "k9",
  community_name: "Grupo da Ana",
  inviter_username: "ana",
  created_at: "2026-12-20T10:00:00Z",
  ...over,
});

type Server = {
  me?: Me;
  mine?: CommunityOut[];
  pending?: CommunityOut[];
  invitations?: InvitationOut[];
  /** Resposta de `PUT /invitations/{id}`. */
  respond?: (id: string, accept: boolean) => unknown;
  /** Resposta de `POST /communities`. */
  create?: (body: CommunityIn) => unknown;
  /** Resposta de `POST /files`. */
  upload?: () => unknown;
};

/** Um servidor falso com estado: aceitar um convite o tira da lista e põe a comunidade em "mine". */
function serve(server: Server = {}) {
  const state = {
    mine: [...(server.mine ?? [])],
    invitations: [...(server.invitations ?? [])],
  };
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? "GET";
    if (path === "/me") return server.me ?? adult;
    if (path === "/communities?scope=mine") {
      return { items: [...state.mine], pending: server.pending ?? [], next_cursor: null };
    }
    if (path === "/invitations" && method === "GET") return [...state.invitations];
    if (path.startsWith("/invitations/") && method === "PUT") {
      const id = path.split("/")[2];
      const { accept } = init!.body as { accept: boolean };
      const result = server.respond ? server.respond(id, accept) : { status: accept ? "active" : "none", role: null };
      if (result instanceof Error) throw result;
      const found = state.invitations.find((i) => i.id === id);
      state.invitations = state.invitations.filter((i) => i.id !== id);
      if (accept && found) state.mine.push(community({ id: found.community_id, name: found.community_name }));
      return result;
    }
    if (path === "/communities" && method === "POST") {
      const body = init!.body as CommunityIn;
      const result = server.create ? server.create(body) : community({ id: "novo", ...body });
      if (result instanceof Error) throw result;
      return result;
    }
    if (path === "/files" && method === "POST") {
      const result = server.upload ? server.upload() : { id: "f1", mime: "image/png", size_bytes: 10 };
      if (result instanceof Error) throw result;
      return result;
    }
    if (path.startsWith("/files/") && method === "DELETE") return undefined;
    throw new Error(`rota inesperada ${method} ${path}`);
  });
}

const posts = (path: string, method: string) =>
  apiMock.mock.calls.filter(([p, i]) => p === path && (i?.method ?? "GET") === method);
const creates = () => posts("/communities", "POST").map(([, i]) => i.body as CommunityIn);
const press = async (label: string) => fireEvent.press(screen.getByRole("button", { name: label }));
const type = async (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);
// Erro 5xx de leitura tem uma nova tentativa depois de 1 s (`retryTransient`).
const SLOW = { timeout: 4000 };
const isDisabled = (el: { props: { accessibilityState?: { disabled?: boolean } } }) =>
  !!el.props.accessibilityState?.disabled;

/**
 * Renderiza e deixa terminar as leituras iniciais (perfil, comunidades, convites) dentro do `act`:
 * senão a mais lenta chega depois de a asserção passar e cai fora dele.
 */
async function show(...args: Parameters<typeof renderScreen>) {
  const view = await renderScreen(...args);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
  return view;
}

beforeEach(() => {
  apiMock.mockReset();
  pickImage.mockReset();
  Object.values(mockRouter).forEach((f) => f.mockReset());
  mockRouter.canGoBack.mockReturnValue(true);
});

// --- lista -----------------------------------------------------------------------------------------

describe("Comunidades: lista", () => {
  test("mostra os cartões das comunidades de que participo e dos pedidos enviados", async () => {
    serve({
      mine: [community(), community({ id: "k2", name: "Grupo de Cálculo", visibility: "private", my_role: "admin" })],
      pending: [community({ id: "k3", name: "Concurso TRT", my_role: null, my_status: "pending" })],
    });
    await show(<ComunidadesScreen />);
    expect(await screen.findByText("ENEM 2027")).toBeTruthy();
    expect(screen.getByText("Grupo de Cálculo")).toBeTruthy();
    expect(screen.getByText("Concurso TRT")).toBeTruthy();
    expect(screen.getByText("Pedido enviado")).toBeTruthy();
    expect(screen.getByText("Administrador")).toBeTruthy();
  });

  test("abrir um cartão leva à comunidade pelo caminho em texto", async () => {
    serve({ mine: [community()] });
    await show(<ComunidadesScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: /^Abrir comunidade ENEM 2027/ }));
    expect(mockRouter.push).toHaveBeenCalledWith(communityHref("k1"));
  });

  test("nome com HTML aparece como texto puro", async () => {
    serve({ mine: [community({ name: "<b>oi</b><script>x()</script>" })] });
    await show(<ComunidadesScreen />);
    expect(await screen.findByText("<b>oi</b><script>x()</script>")).toBeTruthy();
  });

  test("o botão Criar leva à tela de criação", async () => {
    serve({ mine: [community()] });
    await show(<ComunidadesScreen />);
    await screen.findByText("ENEM 2027");
    await press("Criar");
    expect(mockRouter.push).toHaveBeenCalledWith(newCommunityHref());
  });

  test("a entrada Descobrir comunidades aparece para quem participa da rede e leva à busca", async () => {
    serve({ mine: [community()] });
    await show(<ComunidadesScreen />);
    await screen.findByText("ENEM 2027");
    await press("Descobrir comunidades");
    expect(mockRouter.push).toHaveBeenCalledWith(discoverHref());
  });

  test.each([
    ["menor restrito", minor],
    ["adulto sem nome de usuário", noUsername],
  ])("%s não vê a entrada Descobrir", async (_name, who) => {
    serve({ me: who, mine: [community({ visibility: "private" })] });
    await show(<ComunidadesScreen />);
    await screen.findByText("ENEM 2027");
    expect(screen.queryByRole("button", { name: "Descobrir comunidades" })).toBeNull();
    expect(screen.getByRole("button", { name: "Criar" })).toBeTruthy();
  });

  test("a faixa de convites mostra a contagem e leva aos convites", async () => {
    serve({ mine: [community()], invitations: [invitation(), invitation({ id: "i2" })] });
    await show(<ComunidadesScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Você tem 2 convites" }));
    expect(mockRouter.push).toHaveBeenCalledWith(invitationsHref());
  });

  test("a faixa fala no singular com um convite", async () => {
    serve({ mine: [community()], invitations: [invitation()] });
    await show(<ComunidadesScreen />);
    expect(await screen.findByText("Você tem 1 convite")).toBeTruthy();
  });

  test("ao voltar o foco relê comunidades e convites, uma vez cada; na carga inicial também é uma só", async () => {
    serve({ mine: [community({ my_status: "pending", my_role: null })], invitations: [] });
    await show(<ComunidadesScreen />);
    expect(posts("/communities?scope=mine", "GET")).toHaveLength(1);
    expect(posts("/invitations", "GET")).toHaveLength(1);
    expect(screen.getByText("Pedido enviado")).toBeTruthy();

    serve({ mine: [community()], invitations: [invitation()] });
    await focusScreen();
    expect(await screen.findByText("Você tem 1 convite")).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Pedido enviado")).toBeNull());
    expect(posts("/communities?scope=mine", "GET")).toHaveLength(2);
    expect(posts("/invitations", "GET")).toHaveLength(2);
  });

  test("a releitura do foco não mostra o indicador de puxar; o gesto mostra até terminar", async () => {
    serve({ mine: [community()] });
    await show(<ComunidadesScreen />);
    const control = () => screen.getByTestId("comunidades-lista").props.refreshControl.props;
    const answer = apiMock.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    apiMock.mockImplementation(async (...args: [string]) => {
      await gate;
      return answer(...args);
    });
    await focusScreen();
    expect(control().refreshing).toBe(false);
    let pulled!: Promise<void>;
    await act(async () => void (pulled = control().onRefresh()));
    expect(control().refreshing).toBe(true);
    await act(async () => {
      release();
      await pulled;
    });
    expect(control().refreshing).toBe(false);
  });

  test("sem convites a faixa não aparece", async () => {
    serve({ mine: [community()], invitations: [] });
    await show(<ComunidadesScreen />);
    await screen.findByText("ENEM 2027");
    expect(screen.queryByText(/Você tem/)).toBeNull();
  });

  test("vazio: texto e as duas ações reais, Criar e Descobrir", async () => {
    serve({ mine: [] });
    await show(<ComunidadesScreen />);
    expect(await screen.findByText("Você ainda não está em nenhuma comunidade")).toBeTruthy();
    await press("Criar uma comunidade");
    expect(mockRouter.push).toHaveBeenLastCalledWith(newCommunityHref());
    await press("Descobrir comunidades");
    expect(mockRouter.push).toHaveBeenLastCalledWith(discoverHref());
    // O botão flutuante continua, e a entrada não se repete na faixa de cima.
    expect(screen.getAllByRole("button", { name: "Descobrir comunidades" })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Criar" })).toBeTruthy();
  });

  test("vazio para quem não participa: só a ação Criar, sem Descobrir", async () => {
    serve({ me: minor, mine: [] });
    await show(<ComunidadesScreen />);
    await screen.findByText("Você ainda não está em nenhuma comunidade");
    expect(screen.getByRole("button", { name: "Criar uma comunidade" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Descobrir comunidades" })).toBeNull();
  });

  test("carregando mostra um indicador", async () => {
    apiMock.mockReturnValue(new Promise(() => {}));
    await show(<ComunidadesScreen />);
    expect(screen.getByLabelText("Carregando comunidades")).toBeTruthy();
  });

  test("erro mostra Tentar de novo, que lê a lista outra vez", async () => {
    let fail = true;
    serve({ mine: [community()] });
    const ok = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string, init?: unknown) => {
      if (path === "/communities?scope=mine" && fail) throw new ApiError(500, "Erro 500");
      return ok(path, init as never);
    });
    await show(<ComunidadesScreen />);
    expect(await screen.findByText("Não foi possível carregar. Tente de novo.", {}, SLOW)).toBeTruthy();
    expect(screen.queryByText(/Erro 500/)).toBeNull();
    fail = false;
    await press("Tentar de novo");
    expect(await screen.findByText("ENEM 2027")).toBeTruthy();
  });

  test("funciona no tema escuro", async () => {
    serve({ mine: [community()] });
    await show(<ComunidadesScreen />, { scheme: "dark" });
    const title = await screen.findByText("Comunidades");
    expect(title.props.style).toEqual(expect.arrayContaining([expect.objectContaining({ color: darkColors.ink })]));
  });
});

// --- convites ------------------------------------------------------------------------------------------

describe("Comunidades: convites", () => {
  test("ao voltar o foco relê os convites", async () => {
    serve({ invitations: [] });
    await show(<ConvitesScreen />);
    expect(posts("/invitations", "GET")).toHaveLength(1);
    serve({ invitations: [invitation()] });
    await focusScreen();
    await waitFor(() => expect(screen.queryByText("Nenhum convite no momento")).toBeNull());
    expect(posts("/invitations", "GET")).toHaveLength(2);
  });

  test("lista os convites com Aceitar e Recusar", async () => {
    serve({ invitations: [invitation(), invitation({ id: "i2", community_name: "Física", inviter_username: "bia" })] });
    await show(<ConvitesScreen />);
    expect(await screen.findByText("Grupo da Ana")).toBeTruthy();
    expect(screen.getByText("Convite de @bia")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Aceitar convite para Física" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Recusar convite para Física" })).toBeTruthy();
  });

  test("aceitar responde ao convite, tira da lista e a comunidade aparece em Minhas", async () => {
    serve({ mine: [community()], invitations: [invitation()] });
    await show(
      <>
        <ComunidadesScreen />
        <ConvitesScreen />
      </>,
    );
    await screen.findByRole("button", { name: "Aceitar convite para Grupo da Ana" });
    expect(screen.queryAllByText("Grupo da Ana")).toHaveLength(1); // só no convite
    await press("Aceitar convite para Grupo da Ana");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Aceitar convite para Grupo da Ana" })).toBeNull());
    expect(posts("/invitations/i1", "PUT")[0][1].body).toEqual({ accept: true });
    // A lista de convites sumiu o item e a das minhas ganhou a comunidade (nome no cartão).
    expect(await screen.findByRole("button", { name: /^Abrir comunidade Grupo da Ana/ })).toBeTruthy();
    expect(screen.queryByText("Você tem 1 convite")).toBeNull();
  });

  test("recusar responde ao convite e tira da lista sem criar participação", async () => {
    serve({ mine: [], invitations: [invitation()] });
    await show(<ConvitesScreen />);
    await press((await screen.findByRole("button", { name: "Recusar convite para Grupo da Ana" })).props.accessibilityLabel);
    await waitFor(() => expect(screen.queryByText("Grupo da Ana")).toBeNull());
    expect(posts("/invitations/i1", "PUT")[0][1].body).toEqual({ accept: false });
  });

  test("não dá para responder duas vezes: os botões travam durante a resposta", async () => {
    let release!: (v: unknown) => void;
    serve({ invitations: [invitation()] });
    const ok = apiMock.getMockImplementation()!;
    apiMock.mockImplementation((path: string, init?: { method?: string }) =>
      path.startsWith("/invitations/") && init?.method === "PUT"
        ? new Promise((resolve) => (release = resolve))
        : ok(path, init as never),
    );
    await show(<ConvitesScreen />);
    await screen.findByRole("button", { name: "Aceitar convite para Grupo da Ana" });
    await press("Aceitar convite para Grupo da Ana");
    await waitFor(() =>
      expect(isDisabled(screen.getByRole("button", { name: "Aceitar convite para Grupo da Ana" }))).toBe(true),
    );
    expect(isDisabled(screen.getByRole("button", { name: "Recusar convite para Grupo da Ana" }))).toBe(true);
    await fireEvent.press(screen.getByRole("button", { name: "Aceitar convite para Grupo da Ana" }));
    expect(posts("/invitations/i1", "PUT")).toHaveLength(1);
    await act(async () => release({ status: "active", role: "member" }));
    await waitFor(() =>
      expect(isDisabled(screen.getByRole("button", { name: "Aceitar convite para Grupo da Ana" }))).toBe(false),
    );
  });

  test("limite de participações: o texto do servidor aparece no convite", async () => {
    serve({
      invitations: [invitation()],
      respond: () => new ApiError(409, "Limite de 50 comunidades por pessoa atingido"),
    });
    // O convite continua na lista (o servidor não o consumiu), então o erro fica visível.
    const ok = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path.startsWith("/invitations/") && init?.method === "PUT") {
        throw new ApiError(409, "Limite de 50 comunidades por pessoa atingido");
      }
      return ok(path, init as never);
    });
    await show(<ConvitesScreen />);
    await screen.findByRole("button", { name: "Aceitar convite para Grupo da Ana" });
    await press("Aceitar convite para Grupo da Ana");
    expect(await screen.findByText("Limite de 50 comunidades por pessoa atingido")).toBeTruthy();
    // Não é um convite respondido: o botão volta a funcionar.
    expect(isDisabled(screen.getByRole("button", { name: "Aceitar convite para Grupo da Ana" }))).toBe(false);
  });

  test("sem convites: texto de vazio, sem botões de resposta", async () => {
    serve({ invitations: [] });
    await show(<ConvitesScreen />);
    expect(await screen.findByText("Nenhum convite no momento")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Aceitar/ })).toBeNull();
  });

  test("erro ao carregar mostra Tentar de novo", async () => {
    let fail = true;
    serve({ invitations: [invitation()] });
    const ok = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string, init?: unknown) => {
      if (path === "/invitations" && fail) throw new ApiError(500, "Erro 500");
      return ok(path, init as never);
    });
    await show(<ConvitesScreen />);
    expect(await screen.findByText("Não foi possível carregar. Tente de novo.", {}, SLOW)).toBeTruthy();
    fail = false;
    await press("Tentar de novo");
    expect(await screen.findByText("Grupo da Ana")).toBeTruthy();
  });

  test("não oferece lista de convites enviados nem revogar", async () => {
    serve({ invitations: [invitation()] });
    await show(<ConvitesScreen />);
    await screen.findByText("Grupo da Ana");
    expect(screen.queryByText(/enviados/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /Revogar/i })).toBeNull();
  });
});

// --- criar -------------------------------------------------------------------------------------------------

describe("Comunidades: criar", () => {
  async function open(server: Server = {}) {
    serve(server);
    const view = await show(<NovaScreen />);
    await screen.findByRole("button", { name: "Cancelar" });
    await screen.findByLabelText("Nome");
    return view;
  }

  test("adulto que participa vê as duas opções, com Comunidade por padrão", async () => {
    await open();
    expect(screen.getByRole("tab", { name: "Comunidade" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Grupo de estudos" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Visibilidade Pública" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Escolher imagem" })).toBeTruthy();
    expect(screen.queryByText(/Você pode criar comunidades privadas/)).toBeNull(); // sem aviso
  });

  test("criar comunidade pública chama POST /communities com os campos e abre a nova", async () => {
    await open({ create: (b) => community({ id: "nova-1", ...b }) });
    await type("Nome", "  Estudo ENEM  ");
    await type("Descrição (opcional)", "Revisão diária");
    await press("Categoria Vestibular");
    await press("Entrada com aprovação");
    await press("Criar comunidade");
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith(communityHref("nova-1")));
    expect(apiMock).toHaveBeenCalledWith("/communities", {
      method: "POST",
      body: {
        name: "Estudo ENEM",
        description: "Revisão diária",
        category: "vestibular",
        visibility: "public",
        join_policy: "approval",
      },
    });
  });

  test("privada pela opção Comunidade: entrada só por convite, sem escolher a política", async () => {
    await open();
    await type("Nome", "Turma 3B");
    await press("Visibilidade Privada");
    expect(screen.queryByRole("button", { name: "Entrada livre" })).toBeNull();
    expect(screen.getByText("Só por convite")).toBeTruthy();
    await press("Criar comunidade");
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).toEqual({ name: "Turma 3B", category: "outro", visibility: "private", join_policy: "invite" });
  });

  test("Grupo de estudos: privada com entrada por convite, sem escolha de visibilidade", async () => {
    await open();
    await fireEvent.press(screen.getByRole("tab", { name: "Grupo de estudos" }));
    expect(screen.queryByRole("button", { name: "Visibilidade Pública" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Entrada livre" })).toBeNull();
    await type("Nome", "Grupo de Cálculo");
    await press("Criar grupo");
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).toEqual({
      name: "Grupo de Cálculo",
      category: "outro",
      visibility: "private",
      join_policy: "invite",
    });
    expect(mockRouter.replace).toHaveBeenCalledWith(communityHref("novo"));
  });

  test("menor restrito: só Grupo de estudos, sem opção pública, sem imagem e com o aviso", async () => {
    serve({ me: minor });
    await show(<NovaScreen />);
    expect(await screen.findByText(/Você pode criar comunidades privadas/)).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Comunidade" })).toBeNull();
    expect(screen.queryByText("Pública")).toBeNull();
    expect(screen.queryByRole("button", { name: /Visibilidade/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Escolher imagem" })).toBeNull();
    expect(screen.getByText("Grupo de estudos")).toBeTruthy();
    await type("Nome", "Grupo da turma");
    await press("Criar grupo");
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).toEqual({
      name: "Grupo da turma",
      category: "outro",
      visibility: "private",
      join_policy: "invite",
    });
    expect(pickImage).not.toHaveBeenCalled();
  });

  test("adulto sem nome de usuário: só Grupo de estudos e o aviso, mas pode ter imagem", async () => {
    serve({ me: noUsername });
    await show(<NovaScreen />);
    expect(await screen.findByText(/escolha um nome de usuário no perfil/)).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Comunidade" })).toBeNull();
    expect(screen.queryByText("Pública")).toBeNull();
    expect(screen.getByRole("button", { name: "Escolher imagem" })).toBeTruthy();
  });

  test("erros de campo aparecem como texto e nada é enviado", async () => {
    await open();
    await type("Nome", "ab");
    await press("Criar comunidade");
    expect(screen.getByText("O nome precisa ter de 3 a 60 caracteres.")).toBeTruthy();
    await type("Nome", "x".repeat(61));
    await press("Criar comunidade");
    expect(screen.getByText("O nome precisa ter de 3 a 60 caracteres.")).toBeTruthy();
    await type("Nome", "Nome bom");
    await type("Descrição (opcional)", "d".repeat(501));
    expect(screen.getByText("A descrição pode ter até 500 caracteres.")).toBeTruthy();
    await press("Criar comunidade");
    expect(creates()).toHaveLength(0);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  test("não cria duas vezes: o botão trava enquanto envia", async () => {
    let release!: (v: unknown) => void;
    serve();
    const ok = apiMock.getMockImplementation()!;
    apiMock.mockImplementation((path: string, init?: { method?: string }) =>
      path === "/communities" && init?.method === "POST"
        ? new Promise((resolve) => (release = resolve))
        : ok(path, init as never),
    );
    await show(<NovaScreen />);
    await screen.findByLabelText("Nome");
    await type("Nome", "Estudo ENEM");
    await press("Criar comunidade");
    const busy = screen.getByRole("button", { name: "Criando…" });
    expect(isDisabled(busy)).toBe(true);
    await fireEvent.press(busy);
    await act(async () => release(community({ id: "novo" })));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledTimes(1));
    expect(creates()).toHaveLength(1);
  });

  test("erro 409 do teto de criadas diz o limite", async () => {
    await open({ create: () => new ApiError(409, "Voce ja criou 10 comunidades") });
    await type("Nome", "Estudo ENEM");
    await press("Criar comunidade");
    expect(await screen.findByText(/Você já criou 10 comunidades/)).toBeTruthy();
    expect(mockRouter.replace).not.toHaveBeenCalled();
    // Depois do erro dá para tentar de novo.
    expect(isDisabled(screen.getByRole("button", { name: "Criar comunidade" }))).toBe(false);
  });

  test("erro 409 do teto de participações diz o limite", async () => {
    await open({ create: () => new ApiError(409, "Limite de 50 comunidades por pessoa atingido") });
    await type("Nome", "Estudo ENEM");
    await press("Criar comunidade");
    expect(await screen.findByText(/Você já participa de 50 comunidades/)).toBeTruthy();
  });

  test("outros erros mostram a mensagem da API ou uma genérica, nunca JSON nem pilha", async () => {
    await open({ create: () => new ApiError(403, "Informe seu nome de usuario para criar comunidade publica") });
    await type("Nome", "Estudo ENEM");
    await press("Criar comunidade");
    expect(await screen.findByText("Informe seu nome de usuario para criar comunidade publica")).toBeTruthy();
  });

  test("falha de rede e erro sem texto viram mensagem genérica", async () => {
    await open({ create: () => new ApiError(500, "Erro 500") });
    await type("Nome", "Estudo ENEM");
    await press("Criar comunidade");
    expect(await screen.findByText("Não foi possível concluir. Tente de novo.")).toBeTruthy();
    expect(screen.queryByText(/Erro 500/)).toBeNull();
  });

  test("imagem: sobe pelo seletor e o id vai no corpo", async () => {
    pickImage.mockResolvedValue({ uri: "file:///capa.png", name: "capa.png", mimeType: "image/png" });
    await open();
    await type("Nome", "Estudo ENEM");
    await press("Escolher imagem");
    expect(await screen.findByText("Enviado")).toBeTruthy();
    await press("Criar comunidade");
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0].image_file_id).toBe("f1");
  });

  test("remover a imagem apaga o arquivo e o corpo vai sem ela", async () => {
    pickImage.mockResolvedValue({ uri: "file:///capa.png", name: "capa.png", mimeType: "image/png" });
    await open();
    await type("Nome", "Estudo ENEM");
    await press("Escolher imagem");
    await screen.findByText("Enviado");
    await press("Remover imagem");
    await waitFor(() => expect(posts("/files/f1", "DELETE")).toHaveLength(1));
    await press("Criar comunidade");
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).not.toHaveProperty("image_file_id");
  });

  test("Cancelar apaga a imagem enviada e volta", async () => {
    pickImage.mockResolvedValue({ uri: "file:///capa.png", name: "capa.png", mimeType: "image/png" });
    await open();
    await press("Escolher imagem");
    await screen.findByText("Enviado");
    await press("Cancelar");
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(posts("/files/f1", "DELETE")).toHaveLength(1));
  });

  test("falha no envio da imagem: mensagem e a criação fica bloqueada até remover ou reenviar", async () => {
    pickImage.mockResolvedValue({ uri: "file:///capa.png", name: "capa.png", mimeType: "image/png" });
    await open({ upload: () => new ApiError(422, "Imagem invalida") });
    await type("Nome", "Estudo ENEM");
    await press("Escolher imagem");
    expect(await screen.findByText(/Imagem inválida/)).toBeTruthy();
    await press("Criar comunidade");
    expect(creates()).toHaveLength(0);
    await press("Remover imagem");
    await press("Criar comunidade");
    await waitFor(() => expect(creates()).toHaveLength(1));
  });

  test("Cancelar sem imagem só volta; sem histórico vai à lista", async () => {
    mockRouter.canGoBack.mockReturnValue(false);
    await open();
    await press("Cancelar");
    expect(mockRouter.replace).toHaveBeenCalledWith("/comunidades");
  });

  test("perfil que não carrega mostra Tentar de novo no lugar do formulário", async () => {
    apiMock.mockRejectedValue(new ApiError(500, "Erro 500"));
    await show(<NovaScreen />);
    expect(await screen.findByText("Não foi possível carregar.", {}, SLOW)).toBeTruthy();
    expect(screen.queryByLabelText("Nome")).toBeNull();
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
  });
});
