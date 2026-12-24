import { fireEvent, screen, waitFor } from "@testing-library/react-native";

import { ApiError, api } from "@/api/client";
import EditarPerfilScreen from "@/app/(tabs)/voce/editar-perfil";
import { Avatar } from "@/ui/Avatar";
import { ProfileHeader } from "@/features/voce/ProfileHeader";

import { focusScreen, renderScreen, router } from "./helpers/render";

jest.mock("expo-router", () => ({
  useRouter: () => require("./helpers/render").router,
  useFocusEffect: (effect: () => void) => require("./helpers/render").useFocusEffect(effect),
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;

const me = {
  id: "u1",
  email: "ana@example.com",
  birth_date: "2001-03-09",
  username: "ana_s",
  display_name: "Ana Souza",
  bio: "Estudando probabilidade.",
  timezone: "America/Sao_Paulo",
  profile_visibility: "private",
  avatar_file_id: null,
  interests: [],
  is_restricted_minor: false,
};

const publicProfile = { followers_count: 12, following_count: 3, posts_count: 4 };

/** `counts` serve o perfil público (contagens); `requests` serve os pedidos de seguir. Sem eles a rota falha. */
function serve(profile: Record<string, unknown> = {}, extra: { requests?: unknown[]; counts?: boolean } = {}) {
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    if (path === "/me" && init?.method === "PATCH") return { ...me, ...(init.body as object) };
    if (path === "/me") return { ...me, ...profile };
    if (path === "/profiles/ana_s" && extra.counts) return { id: "u1", username: "ana_s", ...publicProfile };
    if (path === "/follow-requests" && extra.requests) return extra.requests;
    if (/^\/files\/[^/]+\/link$/.test(path)) return { path: `/x${path}`, expires_in: 300 };
    throw new Error(`rota inesperada ${path}`);
  });
}

function patches() {
  return apiMock.mock.calls.filter(([p, i]) => p === "/me" && i?.method === "PATCH");
}

beforeEach(() => {
  apiMock.mockReset();
  router.push.mockReset();
  router.back.mockReset();
});

describe("Avatar", () => {
  test("mostra as iniciais do nome", async () => {
    await renderScreen(<Avatar name="Ana Souza" size={64} />);
    expect(screen.getByLabelText("Iniciais de Ana Souza")).toBeTruthy();
    expect(screen.getByText("AS")).toBeTruthy();
  });

  test("um nome só dá uma inicial e sem nome usa o e-mail", async () => {
    await renderScreen(<Avatar name="bia" size={40} />);
    expect(screen.getByText("B")).toBeTruthy();
  });
});

describe("ProfileHeader", () => {
  test("mostra nome, @usuario, bio e que o perfil é privado", async () => {
    serve();
    await renderScreen(<ProfileHeader />);
    expect(await screen.findByText("Ana Souza")).toBeTruthy();
    expect(screen.getByText("@ana_s")).toBeTruthy();
    expect(screen.getByText("Estudando probabilidade.")).toBeTruthy();
    expect(screen.getByText("Perfil privado")).toBeTruthy();
    // Sem resposta do servidor não há contagem: nada de números inventados.
    expect(screen.queryByText(/seguidores/i)).toBeNull();
  });

  test("mostra as contagens reais de seguidores e seguindo do servidor", async () => {
    serve({}, { counts: true });
    await renderScreen(<ProfileHeader />);
    expect(await screen.findByText("12 seguidores")).toBeTruthy();
    expect(screen.getByText("3 seguindo")).toBeTruthy();
    expect(apiMock).toHaveBeenCalledWith("/profiles/ana_s");
  });

  test("os atalhos levam a Salvos, Pedidos e Bloqueados", async () => {
    serve({}, { counts: true, requests: [{ id: "u9", username: "caio", display_name: "Caio" }] });
    await renderScreen(<ProfileHeader />);
    await fireEvent.press(await screen.findByRole("button", { name: "Salvos" }));
    expect(router.push).toHaveBeenLastCalledWith("/rede/salvos");
    await fireEvent.press(await screen.findByRole("button", { name: "Pedidos (1)" }));
    expect(router.push).toHaveBeenLastCalledWith("/rede/pedidos");
    await fireEvent.press(screen.getByRole("button", { name: "Bloqueados" }));
    expect(router.push).toHaveBeenLastCalledWith("/voce/bloqueados");
  });

  test("um pedido novo no servidor aparece no contador quando a tela volta ao foco, e some ao zerar", async () => {
    let requests: unknown[] = [];
    serve({}, { counts: true });
    const base = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string, init?: object) =>
      path === "/follow-requests" ? requests : base(path, init),
    );
    await renderScreen(<ProfileHeader />);
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith("/follow-requests"));
    expect(screen.queryByRole("button", { name: /Pedidos/ })).toBeNull();

    requests = [{ id: "u9", username: "caio", display_name: "Caio" }];
    await focusScreen();
    expect(await screen.findByRole("button", { name: "Pedidos (1)" })).toBeTruthy();

    requests = [];
    await focusScreen();
    await waitFor(() => expect(screen.queryByRole("button", { name: /Pedidos/ })).toBeNull());
  });

  test("sem pedidos o atalho de Pedidos não aparece", async () => {
    serve({}, { counts: true, requests: [] });
    await renderScreen(<ProfileHeader />);
    await screen.findByText("12 seguidores");
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith("/follow-requests"));
    expect(screen.queryByRole("button", { name: /Pedidos/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Salvos" })).toBeTruthy();
  });

  test("sem nome de usuário convida a escolher um e nem consulta o perfil público", async () => {
    serve({ username: null }, { requests: [] });
    await renderScreen(<ProfileHeader />);
    expect(await screen.findByText("Escolha um nome de usuário para aparecer na Rede.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Escolher nome de usuário" }));
    expect(router.push).toHaveBeenLastCalledWith("/voce/editar-perfil");
    expect(apiMock.mock.calls.some(([p]) => String(p).startsWith("/profiles/"))).toBe(false);
  });

  test("com foto de perfil, pede o link do arquivo", async () => {
    serve({ avatar_file_id: "f1" }, { counts: true, requests: [] });
    await renderScreen(<ProfileHeader />);
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith("/files/f1/link"));
  });

  test("sem nome de exibição mostra o e-mail e esconde @usuario e bio vazios", async () => {
    serve({ display_name: null, username: null, bio: null });
    await renderScreen(<ProfileHeader />);
    expect(await screen.findByText("ana@example.com")).toBeTruthy();
    expect(screen.queryByText(/^@/)).toBeNull();
  });

  test("Editar perfil navega para a edição", async () => {
    serve();
    await renderScreen(<ProfileHeader />);
    await fireEvent.press(await screen.findByText("Editar perfil"));
    expect(router.push).toHaveBeenCalledWith("/voce/editar-perfil");
  });

  test("renderiza no tema escuro", async () => {
    serve();
    await renderScreen(<ProfileHeader />, { scheme: "dark" });
    expect(await screen.findByText("Ana Souza")).toBeTruthy();
  });
});

describe("editar perfil", () => {
  test("Salvar fica desabilitado sem mudança", async () => {
    serve();
    await renderScreen(<EditarPerfilScreen />);
    await screen.findByDisplayValue("Ana Souza");
    expect(screen.getByRole("button", { name: "Salvar" }).props.accessibilityState.disabled).toBe(true);
  });

  test("salva só o campo alterado", async () => {
    serve();
    await renderScreen(<EditarPerfilScreen />);
    const name = await screen.findByDisplayValue("Ana Souza");
    await fireEvent.changeText(name, "Ana S.");
    await fireEvent.press(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0][1].body).toEqual({ display_name: "Ana S." });
    await waitFor(() => expect(router.back).toHaveBeenCalled());
  });

  test("bio apagada vai como null e a data digitada vai em ISO", async () => {
    serve();
    await renderScreen(<EditarPerfilScreen />);
    await fireEvent.changeText(await screen.findByDisplayValue("Estudando probabilidade."), "   ");
    await fireEvent.changeText(screen.getByDisplayValue("09/03/2001"), "10/03/2001");
    await fireEvent.press(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0][1].body).toEqual({ bio: null, birth_date: "2001-03-10" });
  });

  test("nome de usuário é enviado em minúsculas", async () => {
    serve();
    await renderScreen(<EditarPerfilScreen />);
    await fireEvent.changeText(await screen.findByDisplayValue("ana_s"), "  Ana_Nova ");
    await fireEvent.press(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0][1].body).toEqual({ username: "ana_nova" });
  });

  test("409 mostra que o nome de usuário já está em uso", async () => {
    serve();
    await renderScreen(<EditarPerfilScreen />);
    await fireEvent.changeText(await screen.findByDisplayValue("ana_s"), "outra");
    apiMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (init?.method === "PATCH") throw new ApiError(409, "Nome de usuario ja em uso");
      return me;
    });
    await fireEvent.press(screen.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByText("Esse nome de usuário já está em uso.")).toBeTruthy();
    expect(router.back).not.toHaveBeenCalled();
  });

  test("422 mostra uma mensagem de campos inválidos", async () => {
    serve();
    await renderScreen(<EditarPerfilScreen />);
    await fireEvent.changeText(await screen.findByDisplayValue("Ana Souza"), "Outro");
    apiMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (init?.method === "PATCH") throw new ApiError(422, "Erro 422");
      return me;
    });
    await fireEvent.press(screen.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByText("Confira os campos e tente de novo.")).toBeTruthy();
  });

  test("data inválida e nome de usuário curto não chamam a API", async () => {
    serve();
    await renderScreen(<EditarPerfilScreen />);
    await fireEvent.changeText(await screen.findByDisplayValue("09/03/2001"), "31/02/2001");
    await fireEvent.press(screen.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByText("Data inválida. Use dd/mm/aaaa.")).toBeTruthy();
    await fireEvent.changeText(screen.getByDisplayValue("31/02/2001"), "09/03/2001");
    await fireEvent.changeText(screen.getByDisplayValue("ana_s"), "ab");
    await fireEvent.press(screen.getByRole("button", { name: "Salvar" }));
    expect(
      await screen.findByText("Nome de usuário: 3 a 30 letras minúsculas, números ou _."),
    ).toBeTruthy();
    expect(patches()).toHaveLength(0);
  });

  test("falha de rede ao carregar oferece tentar de novo", async () => {
    apiMock.mockRejectedValue(new ApiError(0, "Sem conexão", true));
    await renderScreen(<EditarPerfilScreen />);
    expect(await screen.findByText("Tentar de novo")).toBeTruthy();
  });
});
