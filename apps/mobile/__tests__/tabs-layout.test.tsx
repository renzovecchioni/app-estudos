import { fireEvent, screen } from "@testing-library/react-native";

import { ApiError, api } from "@/api/client";
import TabsLayout from "@/app/(tabs)/_layout";

import { renderScreen } from "./helpers/render";

const mockTabs: string[] = [];
jest.mock("expo-router", () => {
  const { Text } = require("react-native");
  const Tabs = ({ children }: { children: unknown }) => <>{children}</>;
  Tabs.Screen = ({ options }: { options: { title: string } }) => {
    mockTabs.push(options.title);
    return null;
  };
  return { Tabs, Redirect: ({ href }: { href: string }) => <Text>{`redirect:${href}`}</Text> };
});
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/lib/reminders", () => ({ remindersSupported: false, syncReminder: jest.fn() }));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;

beforeEach(() => {
  apiMock.mockReset();
  mockTabs.length = 0;
});

test("sem matrícula o usuário é levado ao onboarding", async () => {
  apiMock.mockResolvedValue([]);
  await renderScreen(<TabsLayout />);
  expect(await screen.findByText("redirect:/onboarding")).toBeTruthy();
});

test("com matrícula registra as cinco abas na ordem Rede, Comunidades, Aprender, IA, Você", async () => {
  apiMock.mockResolvedValue([{ subject_id: "s1", daily_minutes: 20 }]);
  await renderScreen(<TabsLayout />);
  await screen.findByText("Você", {}, { timeout: 100 }).catch(() => undefined);
  await new Promise((r) => setTimeout(r, 50));
  expect([...new Set(mockTabs)]).toEqual(["Rede", "Comunidades", "Aprender", "IA", "Você"]);
});

test("falha ao carregar as matrículas oferece tentar de novo", async () => {
  apiMock.mockRejectedValueOnce(new ApiError(0, "Sem conexão", true));
  await renderScreen(<TabsLayout />);
  const retry = await screen.findByLabelText("Tentar de novo");
  apiMock.mockResolvedValue([]);
  await fireEvent.press(retry);
  expect(await screen.findByText("redirect:/onboarding")).toBeTruthy();
});
