import { fireEvent, screen, waitFor } from "@testing-library/react-native";

import { ApiError, api } from "@/api/client";
import ConfiguracoesScreen from "@/app/(tabs)/voce/configuracoes";

import { renderScreen } from "./helpers/render";

jest.mock("expo-router", () => ({
  useRouter: () => require("./helpers/render").router,
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

let mockSupported = true;
const mockPermission = jest.fn();
const mockSync = jest.fn(async (..._args: unknown[]) => {});
jest.mock("@/lib/reminders", () => ({
  get remindersSupported() {
    return mockSupported;
  },
  ensureReminderPermission: () => mockPermission(),
  syncReminder: (...args: unknown[]) => mockSync(...args),
}));

const apiMock = api as jest.Mock;

let settings: Record<string, unknown>;
const me = { id: "u1", email: "a@x.com", timezone: "America/Sao_Paulo" };

beforeEach(() => {
  apiMock.mockReset();
  mockPermission.mockReset();
  mockSync.mockClear();
  mockSupported = true;
  settings = { daily_goal_minutes: 20, streak_enabled: false, reminders_enabled: false, reminder_time: "19:00" };
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: Record<string, unknown> }) => {
    if (path === "/settings" && init?.method === "PATCH") {
      settings = { ...settings, ...init.body };
      return settings;
    }
    if (path === "/settings") return settings;
    if (path === "/me" && init?.method === "PATCH") return { ...me, ...init.body };
    if (path === "/me") return me;
    throw new Error(`rota inesperada ${path}`);
  });
});

const patches = (path = "/settings") => apiMock.mock.calls.filter(([p, i]) => p === path && i?.method === "PATCH");
const toggle = (label: string, value: boolean) => fireEvent(screen.getByLabelText(label), "valueChange", value);

test("meta fora de 5 a 600 mostra erro e não chama a API", async () => {
  await renderScreen(<ConfiguracoesScreen />);
  const field = await screen.findByLabelText("Meta diária (minutos)");
  for (const bad of ["4", "601", "", "abc", "12.5"]) {
    await fireEvent.changeText(field, bad);
    await fireEvent.press(screen.getByRole("button", { name: "Salvar meta" }));
    expect(await screen.findByText("A meta vai de 5 a 600 minutos.")).toBeTruthy();
  }
  expect(patches()).toHaveLength(0);
});

test("salvar a meta envia só daily_goal_minutes", async () => {
  await renderScreen(<ConfiguracoesScreen />);
  await fireEvent.changeText(await screen.findByLabelText("Meta diária (minutos)"), "45");
  await fireEvent.press(screen.getByRole("button", { name: "Salvar meta" }));
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(patches()[0][1].body).toEqual({ daily_goal_minutes: 45 });
});

test("o interruptor da sequência envia streak_enabled", async () => {
  await renderScreen(<ConfiguracoesScreen />);
  await screen.findByLabelText("Mostrar minha sequência");
  await toggle("Mostrar minha sequência", true);
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(patches()[0][1].body).toEqual({ streak_enabled: true });
  expect(screen.getByText(/1 dia conta com 5 minutos de estudo ou 5 questões respondidas/)).toBeTruthy();
});

test("permissão negada mantém o lembrete desligado e não envia reminders_enabled", async () => {
  mockPermission.mockResolvedValue(false);
  await renderScreen(<ConfiguracoesScreen />);
  await screen.findByLabelText("Lembrete diário");
  await toggle("Lembrete diário", true);
  expect(await screen.findByText("Permita as notificações nos ajustes do aparelho.")).toBeTruthy();
  expect(patches()).toHaveLength(0);
  expect(mockSync).not.toHaveBeenCalled();
});

test("permissão concedida liga, salva e só depois agenda", async () => {
  mockPermission.mockResolvedValue(true);
  await renderScreen(<ConfiguracoesScreen />);
  await screen.findByLabelText("Lembrete diário");
  await toggle("Lembrete diário", true);
  await waitFor(() => expect(mockSync).toHaveBeenCalledWith(true, "19:00", 20));
  expect(patches()[0][1].body).toEqual({ reminders_enabled: true });
});

test("se o servidor recusar, nada é agendado", async () => {
  mockPermission.mockResolvedValue(true);
  apiMock.mockImplementation(async (path: string, init?: { method?: string }) => {
    if (init?.method === "PATCH") throw new ApiError(500, "Erro 500");
    if (path === "/settings") return settings;
    return me;
  });
  await renderScreen(<ConfiguracoesScreen />);
  await screen.findByLabelText("Lembrete diário");
  await toggle("Lembrete diário", true);
  expect(await screen.findByText("Não foi possível salvar. Tente de novo.")).toBeTruthy();
  expect(mockSync).not.toHaveBeenCalled();
});

test("desligar o lembrete cancela o agendamento", async () => {
  settings = { ...settings, reminders_enabled: true };
  await renderScreen(<ConfiguracoesScreen />);
  await screen.findByLabelText("Lembrete diário");
  await toggle("Lembrete diário", false);
  await waitFor(() => expect(mockSync).toHaveBeenCalledWith(false, "19:00", 20));
  expect(mockPermission).not.toHaveBeenCalled();
});

test("horário inválido não chama a API; válido salva e reagenda", async () => {
  settings = { ...settings, reminders_enabled: true };
  await renderScreen(<ConfiguracoesScreen />);
  const field = await screen.findByLabelText("Horário do lembrete (HH:MM)");
  await fireEvent.changeText(field, "7:00");
  await fireEvent.press(screen.getByRole("button", { name: "Salvar horário" }));
  expect(await screen.findByText("Use o horário no formato HH:MM, de 00:00 a 23:59.")).toBeTruthy();
  expect(patches()).toHaveLength(0);
  await fireEvent.changeText(field, "07:30");
  await fireEvent.press(screen.getByRole("button", { name: "Salvar horário" }));
  await waitFor(() => expect(mockSync).toHaveBeenCalledWith(true, "07:30", 20));
  expect(patches()[0][1].body).toEqual({ reminder_time: "07:30" });
});

test("na web não há interruptor de lembrete e aparece a explicação", async () => {
  mockSupported = false;
  await renderScreen(<ConfiguracoesScreen />);
  expect(await screen.findByText("Lembretes funcionam no aplicativo do celular.")).toBeTruthy();
  expect(screen.queryByLabelText("Lembrete diário")).toBeNull();
});

test("Usar o fuso deste aparelho envia o fuso do Intl", async () => {
  const spy = jest.spyOn(Intl, "DateTimeFormat").mockImplementation(
    () => ({ resolvedOptions: () => ({ timeZone: "Europe/Lisbon" }) }) as Intl.DateTimeFormat,
  );
  await renderScreen(<ConfiguracoesScreen />);
  expect(await screen.findByText("Fuso atual: America/Sao_Paulo")).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "Usar o fuso deste aparelho" }));
  await waitFor(() => expect(patches("/me")).toHaveLength(1));
  expect(patches("/me")[0][1].body).toEqual({ timezone: "Europe/Lisbon" });
  spy.mockRestore();
});

test("trocar o fuso refaz o que depende do dia local (Hoje, atividade, estatísticas)", async () => {
  const spy = jest.spyOn(Intl, "DateTimeFormat").mockImplementation(
    () => ({ resolvedOptions: () => ({ timeZone: "Europe/Lisbon" }) }) as Intl.DateTimeFormat,
  );
  const { client } = await renderScreen(<ConfiguracoesScreen />);
  const invalidate = jest.spyOn(client, "invalidateQueries");
  await screen.findByText("Fuso atual: America/Sao_Paulo");
  await fireEvent.press(screen.getByRole("button", { name: "Usar o fuso deste aparelho" }));
  await waitFor(() => expect(patches("/me")).toHaveLength(1));
  await waitFor(() => {
    const keys = invalidate.mock.calls.map(([f]) => JSON.stringify((f as { queryKey: unknown }).queryKey));
    expect(keys).toEqual(expect.arrayContaining(['["today"]', '["activity"]', '["learn"]']));
  });
  spy.mockRestore();
});

test("falha ao carregar oferece tentar de novo", async () => {
  apiMock.mockRejectedValue(new ApiError(0, "Sem conexão", true));
  await renderScreen(<ConfiguracoesScreen />);
  expect(await screen.findByText("Tentar de novo")).toBeTruthy();
});

test("renderiza no tema escuro", async () => {
  await renderScreen(<ConfiguracoesScreen />, { scheme: "dark" });
  expect(await screen.findByText("Configurações")).toBeTruthy();
});
