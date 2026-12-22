import { useState } from "react";
import { StyleSheet, Switch, View } from "react-native";

import { useMe, useSettings, useUpdateProfile, useUpdateSettings } from "@/api/productivity";
import type { Settings } from "@/api/types";
import { ensureReminderPermission, remindersSupported, syncReminder } from "@/lib/reminders";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const SAVE_ERROR = "Não foi possível salvar. Tente de novo.";

export default function ConfiguracoesScreen() {
  const settings = useSettings();
  if (settings.isError) return <Screen><ErrorState onRetry={() => settings.refetch()} /></Screen>;
  if (!settings.data) return <Screen><Text>Carregando…</Text></Screen>;
  return <Form settings={settings.data} />;
}

function Form({ settings }: { settings: Settings }) {
  const update = useUpdateSettings();
  const me = useMe();
  const profile = useUpdateProfile();
  const [goal, setGoal] = useState(String(settings.daily_goal_minutes));
  const [time, setTime] = useState(settings.reminder_time);
  const [error, setError] = useState<string | null>(null);

  /** Salva no servidor; se o lembrete estiver ligado, reagenda com os valores salvos. */
  async function save(patch: Partial<Settings>): Promise<Settings | null> {
    setError(null);
    try {
      const saved = await update.mutateAsync(patch);
      await syncReminder(saved.reminders_enabled, saved.reminder_time, saved.daily_goal_minutes);
      return saved;
    } catch {
      setError(SAVE_ERROR);
      return null;
    }
  }

  async function saveGoal() {
    const minutes = Number(goal);
    if (goal.trim() === "" || !Number.isInteger(minutes) || minutes < 5 || minutes > 600)
      return setError("A meta vai de 5 a 600 minutos.");
    await save({ daily_goal_minutes: minutes });
  }

  async function toggleReminder(on: boolean): Promise<void> {
    setError(null);
    if (on && !(await ensureReminderPermission()))
      return setError("Permita as notificações nos ajustes do aparelho.");
    await save({ reminders_enabled: on });
  }

  async function saveTime() {
    if (!TIME_RE.test(time)) return setError("Use o horário no formato HH:MM, de 00:00 a 23:59.");
    await save({ reminder_time: time });
  }

  async function useDeviceTimezone() {
    setError(null);
    try {
      await profile.mutateAsync({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    } catch {
      setError(SAVE_ERROR);
    }
  }

  return (
    <Screen scroll>
      <Text variant="title">Configurações</Text>

      <Card style={styles.gap}>
        <Text variant="heading">Meta diária</Text>
        <Field label="Meta diária (minutos)" value={goal} onChangeText={setGoal} keyboardType="number-pad" />
        <Button label="Salvar meta" onPress={saveGoal} disabled={update.isPending} />
      </Card>

      <Card style={styles.gap}>
        <Text variant="heading">Sequência de dias</Text>
        <View style={styles.switchRow}>
          <Text style={styles.grow}>Mostrar minha sequência</Text>
          <Switch
            accessibilityLabel="Mostrar minha sequência"
            value={settings.streak_enabled}
            onValueChange={(on) => void save({ streak_enabled: on })}
          />
        </View>
        <Text variant="caption">
          Seus estudos são registrados de qualquer forma. 1 dia conta com 5 minutos de estudo ou 5 questões
          respondidas; abrir o aplicativo não conta.
        </Text>
      </Card>

      <Card style={styles.gap}>
        <Text variant="heading">Lembrete diário</Text>
        {remindersSupported ? (
          <>
            <View style={styles.switchRow}>
              <Text style={styles.grow}>Lembrar de estudar</Text>
              <Switch
                accessibilityLabel="Lembrete diário"
                value={settings.reminders_enabled}
                onValueChange={(on) => void toggleReminder(on)}
              />
            </View>
            <Field label="Horário do lembrete (HH:MM)" value={time} onChangeText={setTime} placeholder="19:00" />
            <Button label="Salvar horário" variant="ghost" onPress={saveTime} disabled={update.isPending} />
          </>
        ) : (
          <Text variant="caption">Lembretes funcionam no aplicativo do celular.</Text>
        )}
      </Card>

      <Card style={styles.gap}>
        <Text variant="heading">Fuso horário</Text>
        <Text>{`Fuso atual: ${me.data?.timezone ?? "…"}`}</Text>
        <Text variant="caption">Define em que dia cada estudo conta, inclusive na sequência.</Text>
        <Button label="Usar o fuso deste aparelho" variant="ghost" onPress={useDeviceTimezone} disabled={profile.isPending} />
      </Card>

      <ErrorText>{error}</ErrorText>
    </Screen>
  );
}

const styles = StyleSheet.create({
  gap: { gap: tokens.space.md },
  switchRow: { flexDirection: "row", alignItems: "center", gap: tokens.space.md },
  grow: { flex: 1 },
});
