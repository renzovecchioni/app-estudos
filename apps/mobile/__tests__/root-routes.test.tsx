import { act } from "@testing-library/react-native";
import { Text } from "react-native";
import { renderRouter, screen } from "expo-router/testing-library";

import Index from "@/app/index";
import { RootRoutes } from "@/navigation/RootRoutes";

type Status = "loading" | "in" | "out";
let mockStatus: Status = "out";
const mockListeners = new Set<() => void>();
function setStatus(next: Status) {
  mockStatus = next;
  mockListeners.forEach((l) => l());
}

jest.mock("@/api/session", () => ({
  useSession: () => {
    const { useSyncExternalStore } = require("react");
    const s = useSyncExternalStore(
      (l: () => void) => {
        mockListeners.add(l);
        return () => mockListeners.delete(l);
      },
      () => mockStatus,
    );
    return { status: s };
  },
}));

const Screen = (label: string) => () => <Text>{label}</Text>;
const routes = {
  _layout: () => <RootRoutes />,
  index: Index,
  "(auth)/_layout": () => {
    const { Stack } = require("expo-router");
    return <Stack screenOptions={{ headerShown: false }} />;
  },
  "(auth)/login": Screen("tela de login"),
  "(tabs)/_layout": () => {
    const { Stack } = require("expo-router");
    return <Stack screenOptions={{ headerShown: false }} />;
  },
  "(tabs)/voce/index": Screen("tela voce"),
  onboarding: Screen("tela onboarding"),
  sessao: Screen("tela sessao"),
};

test("sem sessão, abrir a raiz mostra o login", async () => {
  mockStatus = "out";
  await renderRouter(routes, { initialUrl: "/" });
  expect(await screen.findByText("tela de login")).toBeTruthy();
});

test("com sessão, abrir a raiz mostra a aba Você", async () => {
  mockStatus = "in";
  await renderRouter(routes, { initialUrl: "/" });
  expect(await screen.findByText("tela voce")).toBeTruthy();
});

test("sair da conta estando na aba Você leva ao login, não a uma tela em branco", async () => {
  mockStatus = "in";
  await renderRouter(routes, { initialUrl: "/voce" });
  expect(await screen.findByText("tela voce")).toBeTruthy();
  await act(async () => setStatus("out"));
  expect(await screen.findByText("tela de login")).toBeTruthy();
});

test("sessão de questões aberta some quando a sessão do usuário expira", async () => {
  mockStatus = "in";
  await renderRouter(routes, { initialUrl: "/sessao" });
  expect(await screen.findByText("tela sessao")).toBeTruthy();
  await act(async () => setStatus("out"));
  expect(await screen.findByText("tela de login")).toBeTruthy();
});

test("sem sessão, abrir /sessao por link leva ao login", async () => {
  mockStatus = "out";
  await renderRouter(routes, { initialUrl: "/sessao" });
  expect(await screen.findByText("tela de login")).toBeTruthy();
  expect(screen.queryByText("tela sessao")).toBeNull();
});
