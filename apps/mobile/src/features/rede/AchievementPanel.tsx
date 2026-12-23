import { StyleSheet, View } from "react-native";

import type { AchievementType } from "@/api/types";
import { formatDuration } from "@/lib/format";
import { Card } from "@/ui/Card";
import { Chip } from "@/ui/Chip";
import { ErrorState } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { ACHIEVEMENT_TYPES, MIN_STREAK_DAYS, MIN_WEEK_MINUTES } from "./composer";
import type { AchievementProgress } from "./useAchievementProgress";

const days = (n: number) => `${n} ${n === 1 ? "dia" : "dias"}`;

type Props = {
  type: AchievementType;
  onChange: (type: AchievementType) => void;
  progress: AchievementProgress;
};

/** Escolhe o tipo da conquista e mostra o valor real e o mínimo ANTES de publicar. */
export function AchievementPanel({ type, onChange, progress }: Props) {
  const { colors } = useTheme();
  const streak = type === "streak";
  const loadingText = streak ? "Carregando sua sequência…" : "Carregando seu estudo da semana…";
  const errorText = streak ? "Não foi possível carregar sua sequência." : "Não foi possível carregar seu estudo da semana.";
  return (
    <View style={styles.wrap}>
      <Text variant="label">O que compartilhar</Text>
      <View style={styles.row}>
        {ACHIEVEMENT_TYPES.map((t) => (
          <Chip key={t.value} label={t.label} active={t.value === type} onPress={() => onChange(t.value)} />
        ))}
      </View>
      {progress.status === "loading" ? <Text tone="muted">{loadingText}</Text> : null}
      {progress.status === "error" ? <ErrorState message={errorText} onRetry={progress.retry} /> : null}
      {progress.status === "ready" ? (
        <Card color={colors.pastel.mint} style={styles.card}>
          <Text variant="heading" tone="onPastel">
            {streak
              ? `Sua sequência atual: ${days(progress.value)}.`
              : `Nos últimos 7 dias você estudou ${formatDuration(progress.value)}.`}
          </Text>
          <Text tone="onPastelMuted">
            {streak
              ? `Mínimo para compartilhar: ${days(MIN_STREAK_DAYS)}.`
              : `Mínimo para compartilhar: ${MIN_WEEK_MINUTES} minutos.`}
          </Text>
          <Text variant="caption" tone="onPastelMuted">
            O valor é conferido de novo pelo servidor na hora de publicar.
          </Text>
        </Card>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.sm },
  row: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
  card: { gap: tokens.space.xs },
});
