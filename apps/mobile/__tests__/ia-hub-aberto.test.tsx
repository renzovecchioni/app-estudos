import { fireEvent, screen } from "@testing-library/react-native";

import { api } from "@/api/client";
import IaScreen from "@/app/(tabs)/ia/index";
import { HUB_CARDS } from "@/features/ia/hubCards";

import { consent, me, usage } from "./helpers/ai";
import { renderScreen, router } from "./helpers/render";

// Os três cartões têm rota real: este arquivo prova o ramo "cartão aberto" com o `HUB_CARDS` verdadeiro, e
// o convívio com um cartão fechado tirando a rota de "Gravar aula" só durante o teste.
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

/** `/ia/x` existe se houver o módulo da rota (`x.tsx` ou `x/index.tsx`). */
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

beforeEach(() => {
  apiMock.mockReset();
  router.push.mockReset();
  apiMock.mockImplementation(async (path: string) => {
    if (path === "/ai/usage") return usage();
    if (path === "/ai/consent") return consent();
    if (path === "/me") return me();
    throw new Error(`rota inesperada ${path}`);
  });
});

afterEach(() => jest.restoreAllMocks());

test("Gravar aula abre a rota real do preparo", async () => {
  const gravar = HUB_CARDS.find((c) => c.key === "gravar")!;
  expect(gravar.href).toBe("/ia/gravar");
  expect(routeExists(gravar.href as string)).toBe(true);
  await renderScreen(<IaScreen />);
  const open = await screen.findByRole("button", { name: /Gravar aula/ });
  expect(open.props.accessibilityState?.disabled).toBeFalsy();
  await fireEvent.press(open);
  expect(router.push).toHaveBeenCalledTimes(1);
  expect(router.push).toHaveBeenCalledWith("/ia/gravar");
});

test("cartão com href é botão habilitado que abre uma rota existente; os sem href seguem fechados", async () => {
  jest.replaceProperty(HUB_CARDS.find((c) => c.key === "gravar")!, "href", null);
  const tutor = HUB_CARDS.find((c) => c.key === "tutor")!;
  expect(typeof tutor.href).toBe("string");
  expect(routeExists(tutor.href as string)).toBe(true);

  await renderScreen(<IaScreen />);
  const open = await screen.findByRole("button", { name: /Tutor IA/ });
  expect(open.props.accessibilityState?.disabled).toBeFalsy();
  await fireEvent.press(open);
  // Navegação dentro da própria aba IA: não precisa de `withAnchor` (só push vindo de outra aba).
  expect(router.push).toHaveBeenCalledTimes(1);
  expect(router.push).toHaveBeenCalledWith("/ia/tutor");

  // Criar materiais tem rota real e abre, também sem `withAnchor` (é dentro da aba IA).
  const criar = HUB_CARDS.find((c) => c.key === "criar")!;
  expect(routeExists(criar.href as string)).toBe(true);
  await fireEvent.press(screen.getByRole("button", { name: /Criar materiais/ }));
  expect(router.push).toHaveBeenLastCalledWith("/ia/criar");

  // O que não tem href segue fechado: sem botão, com o estado de desabilitado.
  for (const key of ["gravar"]) {
    const card = HUB_CARDS.find((c) => c.key === key)!;
    expect(card.href).toBeNull();
    expect(screen.queryByRole("button", { name: new RegExp(card.title) })).toBeNull();
    expect(screen.getByTestId(`hub-card-${key}`).props.accessibilityState).toEqual({ disabled: true });
  }
});

test("com a IA indisponível o mesmo cartão com href fecha e deixa de ser botão", async () => {
  apiMock.mockImplementation(async (path: string) => {
    if (path === "/ai/usage") return usage({ available: false });
    if (path === "/ai/consent") return consent();
    if (path === "/me") return me();
    throw new Error(`rota inesperada ${path}`);
  });
  await renderScreen(<IaScreen />);
  await screen.findByText("Tutor IA");
  expect(screen.queryByRole("button", { name: /Tutor IA/ })).toBeNull();
  expect(screen.getByTestId("hub-card-tutor").props.accessibilityState).toEqual({ disabled: true });
});
