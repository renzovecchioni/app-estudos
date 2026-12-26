import { fireEvent, screen, waitFor } from "@testing-library/react-native";

import { ApiError, api } from "@/api/client";
import type { AiConsent, AiPreferences } from "@/api/types";
import PreferenciasScreen from "@/app/(tabs)/ia/preferencias";
import PrivacidadeScreen from "@/app/(tabs)/ia/privacidade";

import { consent as makeConsent, me, preferences as makePreferences, usage } from "./helpers/ai";
import { renderScreen, router } from "./helpers/render";

let mockCanGoBack = true;
jest.mock("expo-router", () => ({
  useRouter: () => ({ ...require("./helpers/render").router, canGoBack: () => mockCanGoBack }),
  useFocusEffect: (effect: () => void) => require("./helpers/render").useFocusEffect(effect),
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;

type Init = { method?: string; body?: Record<string, unknown> };

let consent: AiConsent;
let prefs: AiPreferences;
let patchConsent: (body: Record<string, unknown>) => AiConsent | Promise<AiConsent>;

beforeEach(() => {
  apiMock.mockReset();
  Object.values(router).forEach((fn) => fn.mockReset());
  mockCanGoBack = true;
  consent = makeConsent();
  prefs = makePreferences();
  patchConsent = (body) => ({ ...consent, use_history: Boolean(body.use_history) });
  apiMock.mockImplementation(async (path: string, init: Init = {}) => {
    const method = init.method ?? "GET";
    if (path === "/ai/consent" && method === "GET") return consent;
    if (path === "/ai/consent" && method === "PATCH") {
      consent = await patchConsent(init.body ?? {});
      return consent;
    }
    if (path === "/ai/consent" && method === "DELETE") {
      consent = { ...consent, accepted: false, use_history: false, revoked_at: "2026-12-25T10:00:00Z" };
      return undefined;
    }
    if (path === "/ai/data" && method === "DELETE") return undefined;
    if (path === "/ai/preferences" && method === "GET") return prefs;
    if (path === "/ai/preferences" && method === "PUT") {
      prefs = { styles: [], education_level: null, notes: null, ...init.body } as AiPreferences;
      return prefs;
    }
    if (path === "/ai/preferences" && method === "DELETE") {
      prefs = makePreferences();
      return undefined;
    }
    if (path === "/ai/usage") return usage();
    if (path === "/me") return me();
    throw new Error(`rota inesperada ${method} ${path}`);
  });
});

const calls = (path: string, method: string) =>
  apiMock.mock.calls.filter(([p, i]) => p === path && (i?.method ?? "GET") === method);

describe("privacidade", () => {
  test("revogar e apagar dados pedem dois toques, e revogar não apaga nada", async () => {
    await renderScreen(<PrivacidadeScreen />);
    expect(await screen.findByText(/Revogar bloqueia novos usos da IA e não apaga o que você já criou/)).toBeTruthy();

    // Revogar: o primeiro toque só pede confirmação.
    await fireEvent.press(screen.getByRole("button", { name: "Revogar consentimento" }));
    expect(calls("/ai/consent", "DELETE")).toHaveLength(0);
    await fireEvent.press(screen.getByRole("button", { name: "Confirmar revogação" }));
    await waitFor(() => expect(calls("/ai/consent", "DELETE")).toHaveLength(1));
    expect(await screen.findByText("O consentimento não está ativo.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Revogar consentimento" })).toBeNull();
    expect(calls("/ai/data", "DELETE")).toHaveLength(0);

    // Apagar dados é outra ação, e funciona sem consentimento ativo.
    await fireEvent.press(screen.getByRole("button", { name: "Apagar meus dados de IA" }));
    expect(calls("/ai/data", "DELETE")).toHaveLength(0);
    await fireEvent.press(screen.getByRole("button", { name: "Confirmar exclusão" }));
    await waitFor(() => expect(calls("/ai/data", "DELETE")).toHaveLength(1));
    expect(await screen.findByText("Seus dados de IA foram apagados.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Apagar meus dados de IA" })).toBeTruthy();
  });

  test("a exclusão explica o que apaga e o que fica", async () => {
    await renderScreen(<PrivacidadeScreen />);
    await screen.findByRole("button", { name: "Apagar meus dados de IA" });
    expect(screen.getByText(/conversas, materiais gerados e gravações de aula, com áudios e transcrições/)).toBeTruthy();
    expect(screen.getByText(/O que você já salvou nas matérias ou publicou na Rede continua/)).toBeTruthy();
  });

  test("falha ao apagar mostra mensagem clara e mantém o botão", async () => {
    apiMock.mockImplementation(async (path: string, init: Init = {}) => {
      if (path === "/ai/consent" && !init.method) return consent;
      if (path === "/ai/data") throw new ApiError(500, "Erro 500");
      throw new Error(`rota inesperada ${path}`);
    });
    await renderScreen(<PrivacidadeScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Apagar meus dados de IA" }));
    await fireEvent.press(screen.getByRole("button", { name: "Confirmar exclusão" }));
    expect(await screen.findByText("Não foi possível concluir. Tente de novo.")).toBeTruthy();
    expect(screen.queryByText("Seus dados de IA foram apagados.")).toBeNull();
  });

  test("o interruptor do histórico chama a API e reverte no 403 com a mensagem", async () => {
    patchConsent = () => {
      throw new ApiError(403, "Erro 403", false, { code: "history_not_allowed" });
    };
    await renderScreen(<PrivacidadeScreen />);
    const toggle = await screen.findByLabelText("Usar meu histórico de erros");
    expect(toggle.props.value).toBe(false);

    await fireEvent(toggle, "valueChange", true);
    await waitFor(() => expect(calls("/ai/consent", "PATCH")).toHaveLength(1));
    expect(calls("/ai/consent", "PATCH")[0][1].body).toEqual({ use_history: true });
    expect(
      await screen.findByText("O histórico de erros só pode ser usado por maiores de 18 anos com data de nascimento informada."),
    ).toBeTruthy();
    await waitFor(() => expect(screen.getByLabelText("Usar meu histórico de erros").props.value).toBe(false));
  });

  test("o interruptor do histórico liga quando a API aceita", async () => {
    await renderScreen(<PrivacidadeScreen />);
    await fireEvent(await screen.findByLabelText("Usar meu histórico de erros"), "valueChange", true);
    await waitFor(() => expect(screen.getByLabelText("Usar meu histórico de erros").props.value).toBe(true));
    await fireEvent(screen.getByLabelText("Usar meu histórico de erros"), "valueChange", false);
    await waitFor(() => expect(calls("/ai/consent", "PATCH")).toHaveLength(2));
    expect(calls("/ai/consent", "PATCH")[1][1].body).toEqual({ use_history: false });
  });

  test("revogado em outro aparelho: mexer no histórico não reaceita e a tela mostra o estado real", async () => {
    await renderScreen(<PrivacidadeScreen />);
    const toggle = await screen.findByLabelText("Usar meu histórico de erros");
    consent = makeConsent({ accepted: false, revoked_at: "2026-12-26T10:00:00Z" });
    patchConsent = () => {
      throw new ApiError(403, "Erro 403", false, { code: "consent_required" });
    };
    await fireEvent(toggle, "valueChange", true);
    expect(await screen.findByText("O consentimento não está ativo.")).toBeTruthy();
    expect(calls("/ai/consent", "PUT")).toHaveLength(0);
  });

  test("menor restrito não vê o interruptor e lê o porquê", async () => {
    consent = makeConsent({ can_use_history: false });
    await renderScreen(<PrivacidadeScreen />);
    await screen.findByRole("button", { name: "Revogar consentimento" });
    expect(screen.queryByLabelText("Usar meu histórico de erros")).toBeNull();
    expect(screen.getByText(/Usar meu histórico de erros: disponível só para maiores de 18 anos com data de nascimento informada/)).toBeTruthy();
  });

  test("sem consentimento ativo o histórico não aparece (ligar reaceitaria os termos)", async () => {
    consent = makeConsent({ accepted: false, revoked_at: "2026-12-22T10:00:00Z" });
    await renderScreen(<PrivacidadeScreen />);
    await screen.findByText("O consentimento não está ativo.");
    expect(screen.queryByLabelText("Usar meu histórico de erros")).toBeNull();
    expect(screen.getByRole("button", { name: "Apagar meus dados de IA" })).toBeTruthy();
  });
});

describe("preferências", () => {
  const chip = (name: string) => screen.getByRole("button", { name });
  const selected = (name: string) => chip(name).props.accessibilityState?.selected === true;

  test("vários estilos são escolhidos, salvos e redefinidos para o padrão", async () => {
    await renderScreen(<PreferenciasScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Com exemplos" }));
    await fireEvent.press(chip("Direto ao ponto"));
    await fireEvent.press(chip("Médio"));
    await fireEvent.changeText(screen.getByLabelText("Observações para a IA"), "  Explique devagar  ");
    expect(selected("Direto ao ponto")).toBe(true);
    expect(selected("Com exemplos")).toBe(true);
    expect(selected("Aprofundado")).toBe(false);

    await fireEvent.press(screen.getByRole("button", { name: "Salvar preferências" }));
    await waitFor(() => expect(calls("/ai/preferences", "PUT")).toHaveLength(1));
    expect(calls("/ai/preferences", "PUT")[0][1].body).toEqual({
      styles: ["concise", "examples"],
      education_level: "medio",
      notes: "Explique devagar",
    });
    expect(await screen.findByText("Preferências salvas.")).toBeTruthy();

    await fireEvent.press(screen.getByRole("button", { name: "Redefinir" }));
    await waitFor(() => expect(calls("/ai/preferences", "DELETE")).toHaveLength(1));
    await waitFor(() => expect(selected("Direto ao ponto")).toBe(false));
    expect(selected("Com exemplos")).toBe(false);
    expect(selected("Médio")).toBe(false);
    expect(screen.getByLabelText("Observações para a IA").props.value).toBe("");
    expect(screen.getByText("0/300")).toBeTruthy();
  });

  test("tocar de novo tira o estilo e o nível; sem nada marcado envia o padrão", async () => {
    prefs = makePreferences({ styles: ["deep"], education_level: "superior", notes: "x" });
    await renderScreen(<PreferenciasScreen />);
    await waitFor(() => expect(selected("Aprofundado")).toBe(true));
    await fireEvent.press(chip("Aprofundado"));
    await fireEvent.press(chip("Superior"));
    await fireEvent.changeText(screen.getByLabelText("Observações para a IA"), "   ");
    await fireEvent.press(screen.getByRole("button", { name: "Salvar preferências" }));
    await waitFor(() => expect(calls("/ai/preferences", "PUT")).toHaveLength(1));
    expect(calls("/ai/preferences", "PUT")[0][1].body).toEqual({ styles: [], education_level: null, notes: null });
  });

  test("o contador das observações vai até 300 e não passa disso", async () => {
    await renderScreen(<PreferenciasScreen />);
    const notes = await screen.findByLabelText("Observações para a IA");
    expect(screen.getByText("0/300")).toBeTruthy();
    await fireEvent.changeText(notes, "a".repeat(120));
    expect(screen.getByText("120/300")).toBeTruthy();
    await fireEvent.changeText(notes, "b".repeat(350));
    expect(screen.getByText("300/300")).toBeTruthy();
    expect(screen.getByLabelText("Observações para a IA").props.value).toBe("b".repeat(300));
  });

  test("as preferências são declaradas e seguem com a pergunta para o provedor", async () => {
    await renderScreen(<PreferenciasScreen />);
    expect(await screen.findByText(/Você declara o que prefere; o app não adivinha seu estilo/)).toBeTruthy();
    expect(screen.getByText(/enviadas ao provedor de IA junto com suas perguntas/)).toBeTruthy();
  });

  test("falha ao salvar mostra a mensagem e não finge que salvou", async () => {
    apiMock.mockImplementation(async (path: string, init: Init = {}) => {
      if (path === "/ai/preferences" && !init.method) return prefs;
      throw new ApiError(0, "Sem conexão com o servidor", true);
    });
    await renderScreen(<PreferenciasScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Salvar preferências" }));
    expect(await screen.findByText("Sem conexão com a internet. Verifique e tente de novo.")).toBeTruthy();
    expect(screen.queryByText("Preferências salvas.")).toBeNull();
  });
});

describe.each([
  ["privacidade", PrivacidadeScreen, "/ai/consent", "Apagar meus dados de IA"],
  ["preferências", PreferenciasScreen, "/ai/preferences", "Salvar preferências"],
] as const)("Voltar em %s", (_name, Screen, path, loaded) => {
  test("volta à tela anterior; sem anterior, vai ao hub", async () => {
    await renderScreen(<Screen />);
    await screen.findByRole("button", { name: loaded });
    await fireEvent.press(screen.getByRole("button", { name: "Voltar" }));
    expect(router.back).toHaveBeenCalledTimes(1);
    mockCanGoBack = false;
    await fireEvent.press(screen.getByRole("button", { name: "Voltar" }));
    expect(router.replace).toHaveBeenCalledWith("/ia");
  });

  test("também há saída quando a leitura falha", async () => {
    apiMock.mockImplementation(async (p: string) => {
      if (p === path) throw new ApiError(400, "Erro 400"); // 5xx seria repetido antes
      return me();
    });
    await renderScreen(<Screen />);
    expect(await screen.findByRole("button", { name: "Tentar de novo" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Voltar" })).toBeTruthy();
  });
});
