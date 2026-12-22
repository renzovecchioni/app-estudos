// O módulo real exige o ambiente nativo. Nos testes, quem precisa de comportamento próprio
// (ex.: __tests__/reminders.test.ts) sobrescreve este mock com jest.mock("expo-notifications", ...).
export const setNotificationHandler = jest.fn();
export const getPermissionsAsync = jest.fn(async () => ({ granted: false, canAskAgain: true }));
export const requestPermissionsAsync = jest.fn(async () => ({ granted: false }));
export const cancelAllScheduledNotificationsAsync = jest.fn(async () => {});
export const scheduleNotificationAsync = jest.fn(async () => "id");
export const setNotificationChannelAsync = jest.fn(async () => null);
export const AndroidImportance = { DEFAULT: 3 };
export const SchedulableTriggerInputTypes = { DAILY: "daily" };
