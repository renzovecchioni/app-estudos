import { StyleSheet, View } from "react-native";

import { useEnrollments, useFirstTryRate, useSubjects, useTopicStats } from "@/api/hooks";
import { Card } from "@/ui/Card";
import { ErrorState } from "@/ui/ErrorState";
import { ProgressRing } from "@/ui/ProgressRing";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

/** Desempenho do estudante: acerto na primeira tentativa, por assunto e minutos por dia. */
export function DesempenhoSection() {
  const rate = useFirstTryRate();
  const stats = useTopicStats();
  const enrollments = useEnrollments();
  const subjects = useSubjects();

  if (rate.isError || stats.isError) {
    return (
      <ErrorState
        onRetry={() => {
          rate.refetch();
          stats.refetch();
        }}
      />
    );
  }

  const subjectName = new Map((subjects.data ?? []).map((s) => [s.id, s.name]));
  const first = rate.data;

  return (
    <>
      <Card style={styles.gap}>
        <Text variant="label" tone="muted">
          Acerto na primeira tentativa
        </Text>
        {first && first.rate !== null ? (
          <Text
            accessibilityLabel={`Acerto na primeira tentativa: ${Math.round(first.rate * 100)}%`}
            style={styles.big}
          >
            {`${Math.round(first.rate * 100)}%`}
          </Text>
        ) : first ? (
          <Text>Ainda sem dados</Text>
        ) : null}
      </Card>

      <Text variant="heading">Por assunto</Text>
      {stats.data && stats.data.length === 0 ? (
        <Text variant="caption">Resolva questões para ver seu acerto por assunto.</Text>
      ) : null}
      <View style={styles.list}>
        {(stats.data ?? []).map((s) => (
          <View key={s.topic_id} style={styles.row}>
            <ProgressRing tone="onBackground" value={s.attempts > 0 ? s.correct / s.attempts : null} />
            <View style={styles.rowText}>
              <Text variant="label" style={styles.name}>
                {s.topic_name}
              </Text>
              <Text variant="caption">{s.subject_name}</Text>
            </View>
          </View>
        ))}
      </View>

      <Text variant="heading">Minutos por dia</Text>
      <View style={styles.list}>
        {(enrollments.data ?? []).map((e) => (
          <View key={e.subject_id} style={styles.row}>
            <View style={styles.rowText}>
              <Text variant="label" style={styles.name}>
                {subjectName.get(e.subject_id) ?? "Disciplina"}
              </Text>
              <Text variant="caption">{`${e.daily_minutes} min por dia`}</Text>
            </View>
          </View>
        ))}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  gap: { gap: tokens.space.sm },
  big: { fontFamily: tokens.font.title, fontSize: 56 },
  list: { gap: tokens.space.sm },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: tokens.space.md,
    minHeight: tokens.touch.button,
  },
  rowText: { flex: 1, gap: tokens.space.xs },
  name: { fontSize: 16 },
});
