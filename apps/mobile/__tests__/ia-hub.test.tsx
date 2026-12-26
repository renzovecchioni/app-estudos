import { fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { ApiError, api } from "@/api/client";
import type { AiConsent, AiUsage } from "@/api/types";
import IaScreen from "@/app/(tabs)/ia/index";
import { unstable_settings } from "@/app/(tabs)/ia/_layout";
import { AiBadge } from "@/features/ia/AiBadge";
import { HUB_CARDS } from "@/features/ia/hubCards";
import { darkColors, lightColors } from "@/ui/theme";

import { contrast } from "./helpers/contrast";
import { consent as makeConsent, me, usage as makeUsage } from "./helpers/ai";
import { renderScreen, router } from "./helpers/render";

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

let consent: AiConsent;
let usage: AiUsage | ApiError;

beforeEach(() => {
  apiMock.mockReset();
  router.push.mockReset();
  consent = makeConsent();
  usage = makeUsage();
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: { use_history: boolean } }) => {
    if (path === "/ai/usage") {
      if (usage instanceof ApiError) throw usage;
      return usage;
    }
    if (path === "/ai/consent" && init?.method === "PUT") {
      consent = { ...consent, accepted: true, revoked_at: null, use_history: init.body?.use_history ?? false };
      return consent;
    }
    if (path === "/ai/consent") return consent;
    if (path === "/me") return me();
    throw new Error(`rota inesperada ${path}`);
  });
});

afterEach(() => jest.restoreAllMocks());

/**
 * Os três cartões têm rota hoje. O ramo "fechado" (`href: null`) continua no hub para um cartão futuro, e
 * é provado fechando um cartão de verdade só durante o teste.
 */
const closeCard = (key: string) => {
  const card = HUB_CARDS.find((c) => c.key === key)!;
  jest.replaceProperty(card, "href", null);
  return card;
};

const calls = (path: string, method: string) =>
  apiMock.mock.calls.filter(([p, i]) => p === path && (i?.method ?? "GET") === method);

/** Motivo mostrado dentro do cartão que não pode ser aberto. */
const reasonOf = (key: string) => within(screen.getByTestId(`hub-card-${key}`));

/** Botão que abre o cartão (o rótulo dele é "Título. descrição"). */
const cardButton = (title: string) => screen.queryByRole("button", { name: new RegExp(title) });

/** Rota do Expo Router que o `href` abre: `/ia/tutor` -> `src/app/(tabs)/ia/tutor(.tsx|/index.tsx)`. */
const routeExists = (href: string) => {
  for (const file of [`@/app/(tabs)${href}`, `@/app/(tabs)${href}/index`]) {
    try {
      require(file);
      return true;
    } catch {
      // tenta o próximo arquivo possível
    }
  }
  return false;
};

test("o layout da IA ancora a pilha no hub", () => {
  expect(unstable_settings).toEqual({ initialRouteName: "index" });
});

test("o hub mostra três cartões e nenhum é botão morto", async () => {
  await renderScreen(<IaScreen />);
  expect(await screen.findByText("Tutor IA")).toBeTruthy();
  expect(screen.getByText("Criar materiais")).toBeTruthy();
  expect(screen.getByText("Gravar aula")).toBeTruthy();
  expect(HUB_CARDS.map((c) => c.title)).toEqual(["Tutor IA", "Criar materiais", "Gravar aula"]);

  // Nenhum cartão fechado: cada um é botão habilitado e leva a uma rota que existe de verdade.
  for (const card of HUB_CARDS) {
    expect(typeof card.href).toBe("string");
    expect(routeExists(card.href as string)).toBe(true);
    const open = screen.getByRole("button", { name: new RegExp(card.title) });
    expect(open.props.accessibilityState?.disabled).toBeFalsy();
    expect(reasonOf(card.key).queryByText("Em breve nesta fase")).toBeNull();
    await fireEvent.press(open);
    expect(router.push).toHaveBeenLastCalledWith(card.href);
  }
  expect(router.push).toHaveBeenCalledTimes(3);
});

test.each(HUB_CARDS.map((c) => c.key))("cartão sem rota (%s) não é botão e diz por quê, na tela", async (key) => {
  const card = closeCard(key);
  await renderScreen(<IaScreen />);
  await screen.findByText(card.title);
  expect(cardButton(card.title)).toBeNull();
  expect(screen.getByTestId(`hub-card-${key}`).props.accessibilityState).toEqual({ disabled: true });
  expect(reasonOf(key).getByText("Em breve nesta fase")).toBeTruthy();
  // Os outros dois seguem abertos.
  for (const other of HUB_CARDS.filter((c) => c.key !== key)) expect(cardButton(other.title)).toBeTruthy();
});

test("os atalhos do hub levam a telas que existem", async () => {
  await renderScreen(<IaScreen />);
  await fireEvent.press(await screen.findByRole("button", { name: "Preferências de aprendizado" }));
  expect(router.push).toHaveBeenLastCalledWith("/ia/preferencias");
  await fireEvent.press(screen.getByRole("button", { name: "Privacidade e dados" }));
  expect(router.push).toHaveBeenLastCalledWith("/ia/privacidade");
  expect(routeExists("/ia/preferencias")).toBe(true);
  expect(routeExists("/ia/privacidade")).toBe(true);
});

test("sem consentimento o hub bloqueia os cartões e mostra o cartão de consentimento", async () => {
  consent = makeConsent({ accepted: false, terms_version: null, accepted_at: null });
  await renderScreen(<IaScreen />);
  expect(await screen.findByRole("button", { name: "Aceitar e continuar" })).toBeTruthy();
  for (const card of HUB_CARDS) {
    expect(reasonOf(card.key).getByText("Aceite os termos para usar")).toBeTruthy();
    expect(cardButton(card.title)).toBeNull();
    expect(screen.getByTestId(`hub-card-${card.key}`).props.accessibilityState).toEqual({ disabled: true });
  }

  await fireEvent.press(screen.getByRole("button", { name: "Aceitar e continuar" }));
  await waitFor(() => expect(calls("/ai/consent", "PUT")).toHaveLength(1));
  expect(calls("/ai/consent", "PUT")[0][1].body).toEqual({ accept: true, use_history: false });
  await waitFor(() => expect(screen.queryByRole("button", { name: "Aceitar e continuar" })).toBeNull());
  expect(screen.queryByText("Aceite os termos para usar")).toBeNull();
});

test("quem revogou vê o aviso de revogação e pode aceitar de novo", async () => {
  consent = makeConsent({ accepted: false, revoked_at: "2026-12-22T10:00:00Z" });
  await renderScreen(<IaScreen />);
  expect(await screen.findByText(/Você revogou o consentimento/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Aceitar e continuar" })).toBeTruthy();
});

test("o cartão de consentimento diz que o envio vai a um provedor externo e o áudio é transcrito no servidor", async () => {
  consent = makeConsent({ accepted: false });
  await renderScreen(<IaScreen />);
  await screen.findByRole("button", { name: "Aceitar e continuar" });
  expect(screen.getByText(/provedor externo de IA \(Anthropic\)/)).toBeTruthy();
  expect(screen.getByText(/áudio de aulas é transcrito no servidor do app/)).toBeTruthy();
  // O que ela escolhe enviar (questão da Rede, post salvo, texto colado) pode ser de outra pessoa.
  expect(screen.getByText(/questão da Rede, um post salvo ou um texto colado.*conteúdo de outras pessoas/)).toBeTruthy();
  expect(screen.queryByText(/Os termos mudaram/)).toBeNull();
  // O histórico é opcional e começa desligado.
  const toggle = screen.getByLabelText("Usar meu histórico de erros");
  expect(toggle.props.value).toBe(false);
  await fireEvent(toggle, "valueChange", true);
  await fireEvent.press(screen.getByRole("button", { name: "Aceitar e continuar" }));
  await waitFor(() => expect(calls("/ai/consent", "PUT")).toHaveLength(1));
  expect(calls("/ai/consent", "PUT")[0][1].body).toEqual({ accept: true, use_history: true });
});

test("quem aceitou uma versão antiga do texto é avisado de que ele mudou", async () => {
  consent = makeConsent({ accepted: false, terms_version: "2026-12" });
  await renderScreen(<IaScreen />);
  expect(await screen.findByText(/Os termos mudaram desde o seu aceite/)).toBeTruthy();
  expect(screen.queryByText(/Você revogou o consentimento/)).toBeNull();
  expect(screen.getByRole("button", { name: "Aceitar e continuar" })).toBeTruthy();
});

test("o texto completo do aceite aparece como texto puro, sem link", async () => {
  consent = makeConsent({ accepted: false, text: "Linha **um** <b>dois</b> https://exemplo.com" });
  await renderScreen(<IaScreen />);
  await fireEvent.press(await screen.findByRole("button", { name: "Ler o texto completo" }));
  expect(screen.getByText("Linha **um** <b>dois</b> https://exemplo.com")).toBeTruthy();
});

test("menor restrito não vê a opção de histórico e entende por quê", async () => {
  consent = makeConsent({ accepted: false, can_use_history: false });
  await renderScreen(<IaScreen />);
  await screen.findByRole("button", { name: "Aceitar e continuar" });
  expect(screen.queryByLabelText("Usar meu histórico de erros")).toBeNull();
  expect(screen.getByText(/Usar meu histórico de erros: disponível só para maiores de 18 anos com data de nascimento informada/)).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "Aceitar e continuar" }));
  await waitFor(() => expect(calls("/ai/consent", "PUT")).toHaveLength(1));
  expect(calls("/ai/consent", "PUT")[0][1].body).toEqual({ accept: true, use_history: false });
});

test("aviso fixo de modo de teste quando o provedor é o echo", async () => {
  usage = makeUsage({ provider: "echo", is_test: true });
  await renderScreen(<IaScreen />);
  expect(await screen.findByText(/Modo de teste: nenhuma IA real está ligada/)).toBeTruthy();
  expect(screen.getByText(/\[TESTE — sem IA real\]/)).toBeTruthy();
});

test("sem aviso de teste quando o provedor é real", async () => {
  await renderScreen(<IaScreen />);
  await screen.findByText("Tutor IA");
  expect(screen.queryByText(/Modo de teste/)).toBeNull();
});

test("IA indisponível (sem chave) bloqueia só os cartões da IA e o resto continua", async () => {
  usage = makeUsage({ available: false });
  await renderScreen(<IaScreen />);
  expect(await screen.findByText(/A IA não está disponível agora/)).toBeTruthy();
  expect(screen.getByText(/recursos gratuitos do app continuam funcionando/)).toBeTruthy();
  for (const card of HUB_CARDS) {
    expect(reasonOf(card.key).getByText("IA indisponível agora")).toBeTruthy();
  }
  // Privacidade e preferências não dependem do provedor.
  expect(screen.getByRole("button", { name: "Privacidade e dados" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Preferências de aprendizado" })).toBeTruthy();
});

test("503 na leitura do uso mostra o mesmo estado de indisponível, sem derrubar a tela", async () => {
  usage = new ApiError(503, "A IA não está configurada");
  await renderScreen(<IaScreen />);
  expect(await screen.findByText(/A IA não está disponível agora/)).toBeTruthy();
  // Texto do servidor nunca aparece cru.
  expect(screen.queryByText("A IA não está configurada")).toBeNull();
  expect(screen.getByRole("button", { name: "Privacidade e dados" })).toBeTruthy();
});

test("os medidores mostram usado, limite e quando renovam, no fuso do usuário", async () => {
  await renderScreen(<IaScreen />);
  expect(await screen.findByText("Mensagens do Tutor hoje")).toBeTruthy();
  expect(screen.getByText("3 de 40")).toBeTruthy();
  expect(screen.getByText("Criações de material hoje")).toBeTruthy();
  expect(screen.getByText("1 de 10")).toBeTruthy();
  expect(screen.getByText("Tokens neste mês")).toBeTruthy();
  expect(screen.getByText("12.000 de 1.500.000")).toBeTruthy();
  expect(screen.getByText("Minutos de gravação neste mês")).toBeTruthy();
  expect(screen.getByText("45 de 600")).toBeTruthy();
  // 03:00 UTC = meia-noite em São Paulo.
  expect(screen.getAllByText("Renova em 26/12/2026 às 00:00")).toHaveLength(2);
  expect(screen.getAllByText("Renova em 01/01/2027 às 00:00")).toHaveLength(2);
});

test("medidor esgotado diz em texto que o limite foi atingido", async () => {
  usage = makeUsage({ daily_chat: { used: 40, limit: 40, resets_at: "2026-12-26T03:00:00Z" } });
  await renderScreen(<IaScreen />);
  expect(await screen.findByText("Limite atingido")).toBeTruthy();
  expect(screen.getByText("40 de 40")).toBeTruthy();
});

test("o Tutor IA é um botão habilitado que leva à lista de conversas", async () => {
  const tutor = HUB_CARDS.find((c) => c.key === "tutor")!;
  expect(tutor.href).toBe("/ia/tutor");
  expect(routeExists("/ia/tutor")).toBe(true);
  await renderScreen(<IaScreen />);
  const open = await screen.findByRole("button", { name: /Tutor IA/ });
  expect(open.props.accessibilityState?.disabled).toBeFalsy();
  expect(within(screen.getByTestId("hub-card-tutor")).queryByText("Em breve nesta fase")).toBeNull();
  await fireEvent.press(open);
  expect(router.push).toHaveBeenCalledWith("/ia/tutor");
});

test("Criar materiais é um botão habilitado que leva ao formulário", async () => {
  const criar = HUB_CARDS.find((c) => c.key === "criar")!;
  expect(criar.href).toBe("/ia/criar");
  expect(routeExists("/ia/criar")).toBe(true);
  await renderScreen(<IaScreen />);
  const open = await screen.findByRole("button", { name: /Criar materiais/ });
  expect(open.props.accessibilityState?.disabled).toBeFalsy();
  expect(within(screen.getByTestId("hub-card-criar")).queryByText("Em breve nesta fase")).toBeNull();
  await fireEvent.press(open);
  expect(router.push).toHaveBeenCalledWith("/ia/criar");
});

test("Gravar aula é um botão habilitado que leva ao preparo da gravação", async () => {
  const gravar = HUB_CARDS.find((c) => c.key === "gravar")!;
  expect(gravar.href).toBe("/ia/gravar");
  expect(routeExists("/ia/gravar")).toBe(true);
  await renderScreen(<IaScreen />);
  await fireEvent.press(await screen.findByRole("button", { name: /Gravar aula/ }));
  expect(router.push).toHaveBeenCalledWith("/ia/gravar");
});

test("o cartão fechado diz o motivo no rótulo de acessibilidade", async () => {
  closeCard("gravar");
  await renderScreen(<IaScreen />);
  await screen.findByText("Gravar aula");
  const closed = screen.getByTestId("hub-card-gravar");
  expect(closed.props.accessible).toBe(true);
  expect(closed.props.accessibilityLabel).toMatch(/^Gravar aula\..*Em breve nesta fase\.$/);
});

describe.each([
  ["claro", lightColors],
  ["escuro", darkColors],
] as const)("cartões fechados no tema %s", (name, colors) => {
  test("os fechados não usam opacidade e todos os textos têm pelo menos 4,5:1 sobre o pastel", async () => {
    closeCard("gravar"); // um fechado e dois abertos: os dois ramos na mesma tela
    expect(HUB_CARDS.filter((c) => c.href === null)).toHaveLength(1);
    await renderScreen(<IaScreen />, { scheme: name === "claro" ? "light" : "dark" });
    await screen.findByText("Tutor IA");
    for (const card of HUB_CARDS) {
      const box = screen.getByTestId(`hub-card-${card.key}`);
      if (card.href !== null) {
        // Cartão aberto (botão): o texto sobre o pastel segue com o mesmo contraste.
        for (const text of [card.title, card.description]) {
          const color = StyleSheet.flatten(within(box).getByText(text).props.style).color as string;
          expect(contrast(color, colors.pastel[card.color])).toBeGreaterThanOrEqual(4.5);
        }
        continue;
      }
      const boxStyle = StyleSheet.flatten(box.props.style);
      // Opacidade comporia o texto e o pastel contra o fundo da página e derrubaria o contraste.
      expect(boxStyle.opacity).toBeUndefined();
      expect(boxStyle.borderStyle).toBe("dashed");
      const background = boxStyle.backgroundColor as string;
      expect(background).toBe(colors.pastel[card.color]);
      for (const text of [card.title, card.description, "Em breve nesta fase"]) {
        const color = StyleSheet.flatten(within(box).getByText(text).props.style).color as string;
        expect(contrast(color, background)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe.each([
  ["claro", lightColors],
  ["escuro", darkColors],
] as const)("selo Gerado por IA no tema %s", (name, colors) => {
  test("tem texto e contraste de pelo menos 4,5:1", async () => {
    await renderScreen(<AiBadge />, { scheme: name === "claro" ? "light" : "dark" });
    const label = screen.getByText("Gerado por IA");
    const textColor = StyleSheet.flatten(label.props.style).color as string;
    const box = screen.getByLabelText("Gerado por IA");
    const background = StyleSheet.flatten(box.props.style).backgroundColor as string;
    expect(textColor).toBe(colors.onPastel);
    expect(contrast(textColor, background)).toBeGreaterThanOrEqual(4.5);
  });
});
