import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

const CHANNEL = "lembretes";
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Notificação local só existe no aplicativo do celular; na web não há nada a agendar. */
export const remindersSupported = Platform.OS !== "web";

// Durante uma sessão de foco as notificações do próprio app ficam em silêncio (Task 17).
let focusActive = false;
export const setFocusActive = (active: boolean): void => {
  focusActive = active;
};

if (remindersSupported) {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: !focusActive,
      shouldShowList: !focusActive,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
}

/** Pede a permissão se ainda der; devolve se o app pode notificar. */
export async function ensureReminderPermission(): Promise<boolean> {
  if (!remindersSupported) return false;
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) return true;
  if (!current.canAskAgain) return false;
  return (await Notifications.requestPermissionsAsync()).granted;
}

/** Deixa agendada, no máximo, uma notificação diária: cancela as do app e recria só se ligada. */
export async function syncReminder(enabled: boolean, time: string, goalMinutes: number): Promise<void> {
  if (!remindersSupported) return;
  await Notifications.cancelAllScheduledNotificationsAsync();
  const match = TIME_RE.exec(time);
  if (!enabled || !match) return;
  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync(CHANNEL, {
      name: "Lembretes de estudo",
      importance: Notifications.AndroidImportance.DEFAULT,
    });
  }
  await Notifications.scheduleNotificationAsync({
    content: { title: "Hora de estudar", body: `Sua meta de hoje: ${goalMinutes} minutos.` },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DAILY,
      hour: Number(match[1]),
      minute: Number(match[2]),
      channelId: CHANNEL,
    },
  });
}

/** Troca ou saída da conta: o lembrete (e a meta citada nele) é da conta anterior e não pode seguir tocando. */
export const cancelReminder = (): Promise<void> => syncReminder(false, "", 0);
