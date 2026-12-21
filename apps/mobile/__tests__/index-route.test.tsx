import { screen } from "@testing-library/react-native";

import Index from "@/app/index";

import { renderScreen } from "./helpers/render";

let mockStatus: "in" | "out" = "in";

jest.mock("@/api/session", () => ({
  ...jest.requireActual("@/api/session"),
  useSession: () => ({ status: mockStatus }),
}));
jest.mock("expo-router", () => ({
  Redirect: ({ href }: { href: string }) => {
    const { Text } = require("react-native");
    return <Text>{`redirect:${href}`}</Text>;
  },
}));

test("com sessão, a rota raiz leva para a aba Você", async () => {
  mockStatus = "in";
  await renderScreen(<Index />);
  expect(screen.getByText("redirect:/voce")).toBeTruthy();
});

test("sem sessão, a rota raiz leva ao login (não a uma rota protegida)", async () => {
  mockStatus = "out";
  await renderScreen(<Index />);
  expect(screen.getByText("redirect:/login")).toBeTruthy();
});
