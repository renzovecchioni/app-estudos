import { useState } from "react";
import { StyleSheet, Switch, Text, View } from "react-native";

import {
  useEnrollments,
  useFirstTryRate,
  useLogout,
  useSubjects,
  useTopicStats,
} from "@/api/hooks";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { ErrorState } from "@/ui/ErrorState";
import { ProgressRing } from "@/ui/ProgressRing";
import { Screen } from "@/ui/Screen";
import { tokens } from "@/ui/tokens";

export default function VoceScreen() {
  const rate = useFirstTryRate();
  const stats = useTopicStats();
  const enrollments = useEnrollments();
  const subjects = useSubjects();
  const logout = useLogout();
  // Só interface na v1: não há backend para sequência de dias nem lembretes.
  const [streak, setStreak] = useState(false);
  const [reminders, setReminders] = useState(false);

  if (rate.isError || stats.isError) {
    return (
      <Screen>
        <ErrorState
          onRetry={() => {
            rate.refetch();
            stats.refetch();
          }}
        />
      </Screen>
    );
  }

  const subjectName = new Map((subjects.data ?? []).map((s) => [s.id, s.name]));
  const first = rate.data;

  return (
    <Screen scroll>
      <Text style={styles.title}>Você</Text>

      <Card>
        <Text style={styles.label}>Acerto na primeira tentativa</Text>
        {first && first.rate !== null ? (
          <Text
            accessibilityLabel={`Acerto na primeira tentativa: ${Math.round(first.rate * 100)}%`}
            style={styles.big}
          >
            {`${Math.round(first.rate * 100)}%`}
          </Text>
        ) : first ? (
          <Text style={styles.body}>Ainda sem dados</Text>
        ) : null}
      </Card>

      <Text style={styles.section}>Por assunto</Text>
      {stats.data && stats.data.length === 0 ? (
        <Text style={styles.note}>Resolva questões para ver seu acerto por assunto.</Text>
      ) : null}
      <View style={styles.list}>
        {(stats.data ?? []).map((s) => (
          <View key={s.topic_id} style={styles.row}>
            <ProgressRing value={s.attempts > 0 ? s.correct / s.attempts : null} />
            <View style={styles.rowText}>
              <Text style={styles.name}>{s.topic_name}</Text>
              <Text style={styles.note}>{s.subject_name}</Text>
            </View>
          </View>
        ))}
      </View>

      <Text style={styles.section}>Minutos por dia</Text>
      <View style={styles.list}>
        {(enrollments.data ?? []).map((e) => (
          <View key={e.subject_id} style={styles.row}>
            <View style={styles.rowText}>
              <Text style={styles.name}>{subjectName.get(e.subject_id) ?? "Disciplina"}</Text>
              <Text style={styles.note}>{`${e.daily_minutes} min por dia`}</Text>
            </View>
          </View>
        ))}
      </View>

      <Text style={styles.section}>Opcional</Text>
      <View style={styles.row}>
        <Text style={styles.name}>Sequência de dias</Text>
        <Switch
          accessibilityLabel="Sequência de dias"
          value={streak}
          onValueChange={setStreak}
        />
      </View>
      <View style={styles.row}>
        <Text style={styles.name}>Lembretes</Text>
        <Switch accessibilityLabel="Lembretes" value={reminders} onValueChange={setReminders} />
      </View>

      <Button label="Sair" variant="ghost" disabled={logout.isPending} onPress={() => logout.mutate()} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { fontFamily: tokens.font.title, fontSize: 32, color: tokens.colors.ink },
  section: { fontFamily: tokens.font.title, fontSize: 20, color: tokens.colors.ink },
  label: { fontFamily: tokens.font.bodyMedium, fontSize: 13, color: "#55554F" },
  big: { fontFamily: tokens.font.title, fontSize: 56, color: tokens.colors.ink },
  body: { fontFamily: tokens.font.body, fontSize: 16, color: tokens.colors.ink },
  list: { gap: tokens.space.sm },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.space.md,
    minHeight: tokens.touch.button,
  },
  rowText: { flex: 1, gap: tokens.space.xs },
  name: { fontFamily: tokens.font.bodyMedium, fontSize: 16, color: tokens.colors.ink },
  note: { fontFamily: tokens.font.body, fontSize: 13, color: "#55554F" },
});
