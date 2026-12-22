import { fireEvent, screen } from "@testing-library/react-native";

import AsyncStorage from "@react-native-async-storage/async-storage";

import { api } from "@/api/client";
import { loadActive, saveActive, type ActiveSnapshot } from "@/lib/activeSession";
import type { SubjectCard } from "@/api/types";
import FocoScreen from "@/app/(tabs)/aprender/foco";
import AprenderScreen from "@/app/(tabs)/aprender/index";

import { renderScreen, router } from "./helpers/render";

let mockParams: Record<string, string> = {};
jest.mock("expo-router", () => ({
  useRouter: () => require("./helpers/render").router,
  useLocalSearchParams: () => mockParams,
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;

const card = (id: string, name: string): SubjectCard => ({
  subject_id: id,
  name,
  is_catalog: true,
  exam_date: null,
  daily_minutes: 20,
  topic_count: 2,
  studied_seconds: 0,
  answered: 0,
  correct: 0,
  accuracy: null,
  progress: null,
});

let cards: SubjectCard[];

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
  mockParams = {};
  cards = [card("s-fis", "Física"), card("s-mat", "Matemática")];
  apiMock.mockImplementation(async (path: string) => {
    if (path === "/learn/subjects") return cards;
    throw new Error(`rota inesperada ${path}`);
  });
});

const start = async () => fireEvent.press(await screen.findByRole("button", { name: "Iniciar" }));

test("sem matéria matriculada convida a adicionar e não mostra Iniciar", async () => {
  cards = [];
  await renderScreen(<FocoScreen />);
  expect(await screen.findByText("Adicione uma matéria para estudar")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Iniciar" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Adicionar matéria" }));
  expect(router.push).toHaveBeenCalledWith("/aprender/adicionar");
});

test("a matéria vinda do parâmetro já está escolhida", async () => {
  mockParams = { subjectId: "s-mat" };
  await renderScreen(<FocoScreen />);
  await start();
  expect(router.replace).toHaveBeenCalledWith({
    pathname: "/aprender/[subjectId]/estudar",
    params: { subjectId: "s-mat", method: "free" },
  });
});

test("sem parâmetro é preciso escolher a matéria antes de iniciar", async () => {
  await renderScreen(<FocoScreen />);
  expect((await screen.findByRole("button", { name: "Iniciar" })).props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(await screen.findByRole("button", { name: "Física" }));
  await start();
  expect(router.replace).toHaveBeenCalledWith({
    pathname: "/aprender/[subjectId]/estudar",
    params: { subjectId: "s-fis", method: "free" },
  });
});

test("pomodoro inicia sem minutos", async () => {
  mockParams = { subjectId: "s-fis" };
  await renderScreen(<FocoScreen />);
  await fireEvent.press(await screen.findByRole("button", { name: /Pomodoro/ }));
  await start();
  expect(router.replace).toHaveBeenCalledWith({
    pathname: "/aprender/[subjectId]/estudar",
    params: { subjectId: "s-fis", method: "pomodoro" },
  });
});

test("personalizado com 4 minutos mostra erro e não navega", async () => {
  mockParams = { subjectId: "s-fis" };
  await renderScreen(<FocoScreen />);
  await fireEvent.press(await screen.findByRole("button", { name: "Personalizado" }));
  await fireEvent.changeText(screen.getByLabelText("Duração em minutos"), "4");
  await start();
  expect(await screen.findByText("Use de 5 a 240 minutos.")).toBeTruthy();
  expect(router.replace).not.toHaveBeenCalled();
});

test("personalizado com 50 minutos navega com minutes", async () => {
  mockParams = { subjectId: "s-fis" };
  await renderScreen(<FocoScreen />);
  await fireEvent.press(await screen.findByRole("button", { name: "Personalizado" }));
  await fireEvent.changeText(screen.getByLabelText("Duração em minutos"), "50");
  await start();
  expect(router.replace).toHaveBeenCalledWith({
    pathname: "/aprender/[subjectId]/estudar",
    params: { subjectId: "s-fis", method: "custom", minutes: "50" },
  });
});

test("a meta vai sem espaços nas pontas e vazia some", async () => {
  mockParams = { subjectId: "s-fis" };
  await renderScreen(<FocoScreen />);
  await fireEvent.changeText(await screen.findByLabelText("Meta da sessão (opcional)"), "  Lista 3  ");
  await start();
  expect(router.replace).toHaveBeenLastCalledWith({
    pathname: "/aprender/[subjectId]/estudar",
    params: { subjectId: "s-fis", method: "free", goal: "Lista 3" },
  });
  await fireEvent.changeText(screen.getByLabelText("Meta da sessão (opcional)"), "   ");
  await start();
  expect(router.replace).toHaveBeenLastCalledWith({
    pathname: "/aprender/[subjectId]/estudar",
    params: { subjectId: "s-fis", method: "free" },
  });
});

test("avisa que o modo não bloqueia outros aplicativos", async () => {
  await renderScreen(<FocoScreen />);
  expect(await screen.findByText("Este modo não bloqueia outros aplicativos neste aparelho.")).toBeTruthy();
});

test("o botão Começar estudo da aba Aprender abre a configuração", async () => {
  await renderScreen(<AprenderScreen />);
  await fireEvent.press(await screen.findByRole("button", { name: "Começar estudo" }));
  expect(router.push).toHaveBeenCalledWith("/aprender/foco");
});

const open: ActiveSnapshot = {
  subjectId: "s-fis",
  config: { method: "free", plannedSeconds: null, goal: "" },
  watch: { startedAt: 1_000, runningSince: null, accumulatedMs: 2_400_000 },
  clientId: "33333333-3333-4333-8333-333333333333",
  interruptions: 0,
  savedAt: 5_000,
};

test("com uma sessão aberta não deixa iniciar outra: oferece retomar ou descartar", async () => {
  await saveActive(open);
  await renderScreen(<FocoScreen />);
  expect(await screen.findByText("Você tem uma sessão aberta · Física · 40 min")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Iniciar" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Retomar sessão" }));
  expect(router.replace).toHaveBeenCalledWith({
    pathname: "/aprender/[subjectId]/estudar",
    params: { subjectId: "s-fis", resume: "1" },
  });
  expect(await loadActive()).not.toBeNull();
});

test("Descartar e começar outra apaga a aberta e libera o formulário", async () => {
  await saveActive(open);
  await renderScreen(<FocoScreen />);
  await fireEvent.press(await screen.findByRole("button", { name: "Descartar e começar outra" }));
  expect(await screen.findByRole("button", { name: "Iniciar" })).toBeTruthy();
  expect(await loadActive()).toBeNull();
});
