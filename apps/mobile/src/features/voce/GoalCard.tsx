import { useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";

import { useStreak } from "@/api/productivity";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { ErrorState } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

/** Meta de estudo de hoje. Sempre visível: a atividade é registrada mesmo com a sequência desligada. */
export function GoalCard() {
  const router = useRouter();
  const { colors } = useTheme();
  const streak = useStreak();
  if (streak.isError) return <ErrorState onRetry={() => streak.refetch()} />;
  if (!streak.data) return <Text>Carregando…</Text>;

  const { today, goal_minutes } = streak.data;
  const minutes = Math.floor(today.studied_seconds / 60);
  const fill = Math.min(minutes / goal_minutes, 1);
  return (
    <Card color={colors.pastel.mint} style={styles.gap}>
      <Text variant="heading" tone="onPastel">
        Meta de hoje
      </Text>
      <View
        accessibilityRole="progressbar"
        accessibilityValue={{ min: 0, max: goal_minutes, now: Math.min(minutes, goal_minutes) }}
        style={styles.track}
      >
        <View style={[styles.fill, { width: `${fill * 100}%`, backgroundColor: colors.onPastel }]} />
      </View>
      <Text tone="onPastel">{`${minutes} de ${goal_minutes} min`}</Text>
      {today.goal_met ? <Text tone="onPastel" style={styles.done}>Meta cumprida</Text> : null}
      <Button label="Configurar meta" variant="ghost" onPress={() => router.push("/voce/configuracoes" as never)} />
    </Card>
  );
}

const styles = StyleSheet.create({
  gap: { gap: tokens.space.sm },
  track: { height: 10, borderRadius: 5, backgroundColor: "#FFFFFF99", overflow: "hidden" },
  fill: { height: 10, borderRadius: 5 },
  done: { fontFamily: tokens.font.bodyBold },
});
