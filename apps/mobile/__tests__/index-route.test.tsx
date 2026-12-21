import { screen } from "@testing-library/react-native";

import Index from "@/app/index";

import { renderScreen } from "./helpers/render";

jest.mock("expo-router", () => ({
  Redirect: ({ href }: { href: string }) => {
    const { Text } = require("react-native");
    return <Text>{`redirect:${href}`}</Text>;
  },
}));

test("a rota raiz leva para a aba Você", async () => {
  await renderScreen(<Index />);
  expect(screen.getByText("redirect:/voce")).toBeTruthy();
});
