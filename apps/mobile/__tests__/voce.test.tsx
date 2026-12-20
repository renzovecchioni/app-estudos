import { fireEvent, screen, waitFor } from "@testing-library/react-native";

import { api } from "@/api/client";
import VoceScreen from "@/app/(tabs)/voce";

import { renderScreen } from "./helpers/render";

jest.mock("expo-router", () => ({
  useRouter: () => require("./helpers/render").router,
}));
const mockDelete = jest.fn(async () => {});
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => JSON.stringify({ access: "a", refresh: "r" }),
  setItemAsync: async () => {},
  deleteItemAsync: (...args: unknown[]) => mockDelete(...(args as [])),
}));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;

const stat = {
  topic_id: "t1",
  topic_name: "Probabilidade condicional",
  subject_id: "s1",
  subject_name: "Matemática",
  attempts: 4,
  correct: 3,
  correct_without_hint: 3,
  accuracy: 0.75,
};

function route(rate: number | null) {
  apiMock.mockImplementation(async (path: string, opts?: { method?: string }) => {
    if (path === "/stats/first-try-rate") return { total: rate === null ? 0 : 8, correct: 6, rate };
    if (path === "/stats/topics") return [stat];
    if (path === "/enrollments") return [{ subject_id: "s1", exam_date: null, daily_minutes: 20 }];
    if (path === "/auth/logout" && opts?.method === "POST") return undefined;
    throw new Error(`rota inesperada ${path}`);
  });
}

beforeEach(() => {
  apiMock.mockReset();
  mockDelete.mockClear();
});

describe("tela Você", () => {
  test("sem dados mostra Ainda sem dados", async () => {
    route(null);
    await renderScreen(<VoceScreen />);
    expect(await screen.findByText("Ainda sem dados")).toBeTruthy();
  });

  test("mostra a taxa de primeira tentativa em porcentagem", async () => {
    route(0.75);
    await renderScreen(<VoceScreen />);
    expect(await screen.findByLabelText("Acerto na primeira tentativa: 75%")).toBeTruthy();
  });

  test("lista o acerto por assunto e os minutos diários", async () => {
    route(0.75);
    await renderScreen(<VoceScreen />);
    expect(await screen.findByText("Probabilidade condicional")).toBeTruthy();
    expect(await screen.findByText("20 min por dia")).toBeTruthy();
  });

  test("sequência de dias e lembretes iniciam desligados e não chamam a API", async () => {
    route(0.75);
    await renderScreen(<VoceScreen />);
    const streak = await screen.findByLabelText("Sequência de dias");
    const reminders = screen.getByLabelText("Lembretes");
    expect(streak.props.value).toBe(false);
    expect(reminders.props.value).toBe(false);
    const before = apiMock.mock.calls.length;
    await fireEvent(streak, "valueChange", true);
    expect(apiMock.mock.calls.length).toBe(before);
  });

  test("Sair chama POST /auth/logout e limpa os tokens", async () => {
    route(0.75);
    await renderScreen(<VoceScreen />);
    await fireEvent.press(await screen.findByText("Sair"));
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/auth/logout", {
        method: "POST",
        body: { refresh_token: "r" },
      }),
    );
    await waitFor(() => expect(mockDelete).toHaveBeenCalled());
  });

  test("Sair limpa os tokens mesmo se a chamada de logout falhar", async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/auth/logout") throw new Error("sem rede");
      if (path === "/stats/first-try-rate") return { total: 0, correct: 0, rate: null };
      return [];
    });
    await renderScreen(<VoceScreen />);
    await fireEvent.press(await screen.findByText("Sair"));
    await waitFor(() => expect(mockDelete).toHaveBeenCalled());
  });
});
