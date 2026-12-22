import { useRouter } from "expo-router";
import { StyleSheet } from "react-native";

import { useSettings, useStreak } from "@/api/productivity";
import type { Streak } from "@/api/types";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { ErrorState } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

const days = (n: number) => `${n} ${n === 1 ? "dia" : "dias"}`;

/** Os números da sequência e a regra de dia ativo (montada com os limites do servidor). */
export function StreakStats({ streak, tone }: { streak: Streak; tone?: "onPastel" }) {
  const minutes = Math.round(streak.min_seconds / 60);
  return (
    <>
      <Text variant="heading" tone={tone}>{`Sequência atual ${days(streak.current)}`}</Text>
      <Text tone={tone}>{`Maior sequência ${days(streak.longest)}`}</Text>
      <Text tone={tone}>{`Dias ativos ${streak.active_days_total}`}</Text>
      <Text variant="caption" tone={tone ? "onPastelMuted" : undefined}>
        {`1 dia conta com ${minutes} minutos de estudo ou ${streak.min_questions} questões respondidas.`}
      </Text>
    </>
  );
}

/** Só aparece (e só consulta a API) com a sequência ligada nas configurações. */
export function StreakCard() {
  const settings = useSettings();
  if (!settings.data?.streak_enabled) return null;
  return <StreakCardBody />;
}

function StreakCardBody() {
  const router = useRouter();
  const { colors } = useTheme();
  const streak = useStreak();
  if (streak.isError) return <ErrorState onRetry={() => streak.refetch()} />;
  if (!streak.data) return <Text>Carregando…</Text>;
  return (
    <Card color={colors.pastel.peach} style={styles.gap}>
      <StreakStats streak={streak.data} tone="onPastel" />
      <Button label="Ver calendário" variant="ghost" onPress={() => router.push("/voce/sequencia")} />
    </Card>
  );
}

const styles = StyleSheet.create({ gap: { gap: tokens.space.xs } });
