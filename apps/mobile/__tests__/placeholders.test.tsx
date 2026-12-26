import { screen } from "@testing-library/react-native";

import IaScreen from "@/app/(tabs)/ia/index";

import { renderScreen } from "./helpers/render";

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

describe("aba IA", () => {
  test("não é mais uma tela em construção: mostra o hub com os três recursos", async () => {
    const { api } = require("@/api/client") as { api: jest.Mock };
    api.mockImplementation(async (path: string) => {
      if (path === "/ai/consent") return require("./helpers/ai").consent();
      if (path === "/ai/usage") return require("./helpers/ai").usage();
      if (path === "/me") return require("./helpers/ai").me();
      throw new Error(`rota inesperada ${path}`);
    });
    await renderScreen(<IaScreen />);
    expect(screen.getByText("IA")).toBeTruthy();
    expect(await screen.findByText("Tutor IA")).toBeTruthy();
    expect(screen.getByText("Criar materiais")).toBeTruthy();
    expect(screen.getByText("Gravar aula")).toBeTruthy();
    expect(screen.queryByText("Em construção")).toBeNull();
  });
});
