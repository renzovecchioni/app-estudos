import { Platform } from "react-native";

jest.mock("expo-notifications", () => ({
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  cancelAllScheduledNotificationsAsync: jest.fn(async () => {}),
  scheduleNotificationAsync: jest.fn(async (_request: unknown) => "id"),
  setNotificationChannelAsync: jest.fn(async (_id: string, _channel: unknown) => null),
  setNotificationHandler: jest.fn((_handler: unknown) => {}),
  AndroidImportance: { DEFAULT: 3 },
  SchedulableTriggerInputTypes: { DAILY: "daily" },
}));

import * as Notifications from "expo-notifications";

import {
  ensureReminderPermission,
  remindersSupported,
  setFocusActive,
  syncReminder,
} from "@/lib/reminders";

type Req = { content: { title: string; body: string }; trigger: Record<string, unknown> };
const mockN = Notifications as unknown as {
  getPermissionsAsync: jest.Mock;
  requestPermissionsAsync: jest.Mock;
  cancelAllScheduledNotificationsAsync: jest.Mock;
  scheduleNotificationAsync: jest.Mock<Promise<string>, [Req]>;
  setNotificationChannelAsync: jest.Mock;
  setNotificationHandler: jest.Mock;
};

const handler = mockN.setNotificationHandler.mock.calls[0][0] as {
  handleNotification: () => Promise<Record<string, boolean>>;
};

beforeEach(() => {
  for (const key of ["getPermissionsAsync", "requestPermissionsAsync", "cancelAllScheduledNotificationsAsync", "scheduleNotificationAsync", "setNotificationChannelAsync"] as const)
    mockN[key].mockClear();
  setFocusActive(false);
});

test("o lembrete só é suportado fora da web", () => {
  expect(remindersSupported).toBe(Platform.OS !== "web");
});

test("syncReminder(true) cancela os agendamentos antigos e agenda uma notificação diária", async () => {
  await syncReminder(true, "19:00", 20);
  expect(mockN.cancelAllScheduledNotificationsAsync).toHaveBeenCalledTimes(1);
  expect(mockN.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
  expect(mockN.scheduleNotificationAsync).toHaveBeenCalledWith({
    content: { title: "Hora de estudar", body: "Sua meta de hoje: 20 minutos." },
    trigger: { type: "daily", hour: 19, minute: 0, channelId: "lembretes" },
  });
  const order = [
    mockN.cancelAllScheduledNotificationsAsync.mock.invocationCallOrder[0],
    mockN.scheduleNotificationAsync.mock.invocationCallOrder[0],
  ];
  expect(order[0]).toBeLessThan(order[1]);
});

test("usa hora e minuto do horário informado", async () => {
  await syncReminder(true, "07:45", 30);
  expect(mockN.scheduleNotificationAsync.mock.calls[0][0].trigger).toMatchObject({ hour: 7, minute: 45 });
  expect(mockN.scheduleNotificationAsync.mock.calls[0][0].content.body).toBe("Sua meta de hoje: 30 minutos.");
});

test("syncReminder(false) só cancela", async () => {
  await syncReminder(false, "19:00", 20);
  expect(mockN.cancelAllScheduledNotificationsAsync).toHaveBeenCalledTimes(1);
  expect(mockN.scheduleNotificationAsync).not.toHaveBeenCalled();
});

test.each(["7:00", "24:00", "19:60", "abc", ""])("horário inválido %p não agenda", async (time) => {
  await syncReminder(true, time, 20);
  expect(mockN.scheduleNotificationAsync).not.toHaveBeenCalled();
});

test("no Android cria o canal lembretes antes de agendar", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  await syncReminder(true, "19:00", 20);
  expect(mockN.setNotificationChannelAsync).toHaveBeenCalledWith("lembretes", expect.objectContaining({ name: "Lembretes de estudo" }));
  jest.restoreAllMocks();
});

test("no iOS não cria canal", async () => {
  await syncReminder(true, "19:00", 20);
  expect(mockN.setNotificationChannelAsync).not.toHaveBeenCalled();
});

test("o handler suprime a notificação durante o foco e exibe fora dele", async () => {
  setFocusActive(true);
  expect(await handler.handleNotification()).toMatchObject({ shouldShowBanner: false, shouldShowList: false, shouldPlaySound: false });
  setFocusActive(false);
  expect(await handler.handleNotification()).toMatchObject({ shouldShowBanner: true, shouldShowList: true });
});

describe("permissão", () => {
  test("já concedida: não pede de novo", async () => {
    mockN.getPermissionsAsync.mockResolvedValue({ granted: true, canAskAgain: true });
    expect(await ensureReminderPermission()).toBe(true);
    expect(mockN.requestPermissionsAsync).not.toHaveBeenCalled();
  });

  test("não concedida mas dá para pedir: pede e devolve a resposta", async () => {
    mockN.getPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: true });
    mockN.requestPermissionsAsync.mockResolvedValue({ granted: true });
    expect(await ensureReminderPermission()).toBe(true);
    mockN.requestPermissionsAsync.mockResolvedValue({ granted: false });
    expect(await ensureReminderPermission()).toBe(false);
  });

  test("bloqueada nos ajustes: não pede e devolve falso", async () => {
    mockN.getPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: false });
    expect(await ensureReminderPermission()).toBe(false);
    expect(mockN.requestPermissionsAsync).not.toHaveBeenCalled();
  });
});

test("na web nada é agendado nem cancelado", async () => {
  await jest.isolateModulesAsync(async () => {
    jest.replaceProperty(Platform, "OS", "web");
    const web = require("@/lib/reminders");
    expect(web.remindersSupported).toBe(false);
    await web.syncReminder(true, "19:00", 20);
    expect(await web.ensureReminderPermission()).toBe(false);
  });
  expect(mockN.scheduleNotificationAsync).not.toHaveBeenCalled();
  expect(mockN.cancelAllScheduledNotificationsAsync).not.toHaveBeenCalled();
});
