import { useRouter } from "expo-router";
import { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useSubjects, useTopicStats } from "@/api/hooks";
import { accuracyBySubject } from "@/lib/accuracy";
import { Button } from "@/ui/Button";
import { ErrorState } from "@/ui/ErrorState";
import { ProgressRing } from "@/ui/ProgressRing";
import { Screen } from "@/ui/Screen";
import { subjectColor } from "@/ui/subjectColor";
import { useThemedStyles, type Colors } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

export default function PraticarScreen() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const subjects = useSubjects();
  const stats = useTopicStats();
  const accuracy = useMemo(() => accuracyBySubject(stats.data ?? []), [stats.data]);

  if (subjects.isError || stats.isError) {
    return (
      <Screen>
        <ErrorState
          onRetry={() => {
            subjects.refetch();
            stats.refetch();
          }}
        />
      </Screen>
    );
  }

  return (
    <Screen scroll>
      <Text style={styles.title}>Aprender</Text>
      <Button label="Caderno de erros" variant="ghost" onPress={() => router.push("/aprender/erros")} />
      <View style={styles.grid}>
        {(subjects.data ?? []).map((s) => (
          <Pressable
            key={s.id}
            accessibilityRole="button"
            accessibilityLabel={s.name}
            onPress={() =>
              router.push({ pathname: "/aprender/[subjectId]", params: { subjectId: s.id } })
            }
            style={[styles.tile, { backgroundColor: subjectColor(s.name).bg }]}
          >
            <ProgressRing value={accuracy[s.id] ?? null} />
            <Text style={styles.name}>{s.name}</Text>
          </Pressable>
        ))}
      </View>
    </Screen>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
  title: { fontFamily: tokens.font.title, fontSize: 32, color: c.ink },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.md },
  tile: {
    width: "47%",
    minHeight: 132,
    borderRadius: tokens.radius.card,
    padding: tokens.space.md,
    justifyContent: "space-between",
  },
  name: { fontFamily: tokens.font.title, fontSize: 18, color: c.onPastel },
});
