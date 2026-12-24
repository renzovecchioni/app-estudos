import { screen } from "@testing-library/react-native";
import { cloneElement, type ReactElement } from "react";
import { FlatList, StyleSheet, type FlatListProps } from "react-native";

import { ApiError, api } from "@/api/client";
import type { Me, PublicProfile } from "@/api/types";
import PerfilScreen from "@/app/(tabs)/rede/perfil/[username]";
import RedeScreen from "@/app/(tabs)/rede/index";
import SalvosScreen from "@/app/(tabs)/rede/salvos";

import { renderScreen } from "./helpers/render";

jest.mock("expo-router", () => ({
  useRouter: () => require("./helpers/render").router,
  useLocalSearchParams: () => ({ username: "bia" }),
  useFocusEffect: (effect: () => void) => require("./helpers/render").useFocusEffect(effect),
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;

const me: Me = {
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
};
const profile: PublicProfile = {
  id: "u2",
  username: "bia",
  display_name: "Bia Lima",
  bio: null,
  avatar_file_id: null,
  interests: [],
  followers_count: 0,
  following_count: 0,
  posts_count: 0,
  visibility: "public",
  relationship: { following: "none", follows_me: false, blocked_by_me: false, is_self: false },
};

/** `listFails`: as listas de publicações respondem erro (a lista vazia mostra o aviso de erro). */
function serve(listFails: boolean) {
  apiMock.mockImplementation(async (path: string) => {
    if (path === "/me") return me;
    if (path === "/follow-requests") return [];
    if (path === "/profiles/bia") return profile;
    if (path.startsWith("/feed") || path.startsWith("/saved-posts") || path.startsWith("/profiles/bia/posts")) {
      if (listFails) throw new ApiError(500, "Erro 500");
      return { items: [], next_cursor: null, next_page: null };
    }
    throw new Error(`rota inesperada ${path}`);
  });
}

// O spy NÃO substitui o console.error (chama o original e só registra): nada fica escondido.
let consoleError: jest.SpyInstance;
const isOnLayout = (call: unknown[]) => call.map(String).join(" ").includes("onLayout");
const onLayoutWarnings = () => consoleError.mock.calls.filter(isOnLayout);
const otherErrors = () => consoleError.mock.calls.filter((call) => !isOnLayout(call));
// A lista é um componente de classe: guardamos os props da última renderização.
let lastListProps: FlatListProps<unknown>;
beforeEach(() => {
  apiMock.mockReset();
  const render = FlatList.prototype.render;
  jest.spyOn(FlatList.prototype, "render").mockImplementation(function (this: FlatList<unknown>) {
    lastListProps = this.props;
    return render.call(this);
  });
  consoleError = jest.spyOn(console, "error");
});
afterEach(() => {
  consoleError.mockRestore();
  jest.restoreAllMocks();
});

/**
 * O `VirtualizedList` do react-native-web clona o `ListEmptyComponent` com `onLayout` e `style`
 * (o do React Native nativo pula Fragment, por isso o aviso só aparece na web). Aqui repetimos esse
 * clone com os mesmos props e renderizamos o resultado: um Fragment acusa o aviso do React.
 */
async function renderLikeWeb() {
  const empty = lastListProps.ListEmptyComponent as ReactElement;
  const cloned = cloneElement(empty, {
    onLayout: () => {},
    style: StyleSheet.compose(undefined, (empty.props as { style?: object }).style),
  } as object);
  await renderScreen(cloned);
}

describe("ListEmptyComponent da PostList não é um Fragment (clone do react-native-web)", () => {
  test.each([
    ["feed vazio", <RedeScreen key="a" />, false, "Ainda não há publicações"],
    ["feed com erro", <RedeScreen key="b" />, true, "Não foi possível carregar. Tente de novo."],
    ["salvos vazio", <SalvosScreen key="c" />, false, null],
    ["perfil vazio", <PerfilScreen key="d" />, false, null],
  ])("%s", async (_name, ui, listFails, text) => {
    serve(listFails);
    await renderScreen(ui);
    if (text) expect(await screen.findByText(text, {}, { timeout: 4000 })).toBeTruthy();
    else await screen.findAllByText(/./);
    await renderLikeWeb();
    expect(onLayoutWarnings()).toHaveLength(0);
    expect(otherErrors()).toEqual([]);
  });

  test("feed carregando (indicador)", async () => {
    apiMock.mockImplementation(() => new Promise(() => {})); // nunca responde
    await renderScreen(<RedeScreen />);
    expect(await screen.findByLabelText("Carregando publicações")).toBeTruthy();
    await renderLikeWeb();
    expect(onLayoutWarnings()).toHaveLength(0);
    expect(otherErrors()).toEqual([]);
  });
});
