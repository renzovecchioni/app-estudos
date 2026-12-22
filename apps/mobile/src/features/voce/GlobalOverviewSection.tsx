import { StyleSheet, View } from "react-native";

import { useGlobalOverview } from "@/api/productivity";
import type { GlobalOverview, OverviewPeriod } from "@/api/types";
import { PERIODS, Stat, pct, pointLabel } from "@/features/aprender/OverviewSection";
import { formatDuration } from "@/lib/format";
import { BarChart } from "@/ui/BarChart";
import { BarList } from "@/ui/BarList";
import { Card } from "@/ui/Card";
import { DonutChart } from "@/ui/DonutChart";
import { ErrorState } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

export { PERIODS };

const HARD_MIN_ATTEMPTS = 5;
const HARD_MAX = 3;

/** Até 3 matérias com menor acerto; com menos de 5 tentativas o número ainda não diz nada. */
function hardest(data: GlobalOverview) {
  return data.subjects
    .filter((s) => s.accuracy !== null && s.answered >= HARD_MIN_ATTEMPTS)
    .sort((a, b) => (a.accuracy as number) - (b.accuracy as number))
    .slice(0, HARD_MAX);
}

function Content({ data }: { data: GlobalOverview }) {
  const { points, granularity } = data.series;
  const hard = hardest(data);
  const goalText =
    data.goal.rate === null ? "Ainda sem dados" : `${data.goal.days_met} de ${data.goal.days_in_period} ${data.goal.days_in_period === 1 ? "dia" : "dias"}`;
  return (
    <>
      <View style={styles.row}>
        <Card style={[styles.half, styles.card]}>
          <Text variant="caption">Horas estudadas</Text>
          <Text variant="heading">{formatDuration(data.studied_seconds_total)}</Text>
        </Card>
        <Card style={[styles.half, styles.card]}>
          <Text variant="caption">Últimos 7 dias</Text>
          <Text variant="heading">{formatDuration(data.studied_seconds_last_7d)}</Text>
        </Card>
      </View>

      <Card style={styles.card}>
        <View style={styles.stats}>
          <Stat label="Respondidas" value={String(data.answered)} />
          <Stat label="Certas" value={String(data.correct)} />
          <Stat label="Erradas" value={String(data.incorrect)} />
          <Stat label="Acerto" value={pct(data.accuracy)} />
          <Stat label="Acerto na 1ª tentativa" value={pct(data.first_try.rate)} />
        </View>
      </Card>

      <Card style={styles.card}>
        <Text variant="heading">Tempo de estudo</Text>
        <BarChart
          points={points.map((p) => ({
            label: pointLabel(p.date, granularity, points.length),
            value: p.seconds,
          }))}
          format={formatDuration}
          emptyMessage="Nenhum tempo registrado neste período."
        />
      </Card>

      <Card style={styles.card}>
        <Text variant="heading">Acertos e erros</Text>
        <DonutChart
          correct={data.correct}
          incorrect={data.incorrect}
          emptyMessage="Resolva questões para ver seu desempenho."
        />
      </Card>

      <Card style={styles.card}>
        <Text variant="heading">Desempenho por matéria</Text>
        <BarList
          items={data.subjects.map((s) => ({
            label: s.name,
            value: s.accuracy,
            detail: s.accuracy === null ? undefined : `${pct(s.accuracy)} · ${s.answered} questões`,
          }))}
          emptyMessage="Adicione matérias na aba Aprender para ver o desempenho."
        />
      </Card>

      <Card style={styles.card} testID="dificuldade">
        <Text variant="heading">Matérias com maior dificuldade</Text>
        {hard.length === 0 ? (
          <Text variant="caption">Resolva mais questões para ver isso.</Text>
        ) : (
          hard.map((s) => (
            <View key={s.subject_id} style={styles.hardRow} testID="dificuldade-item">
              <Text variant="label" style={styles.hardName}>
                {s.name}
              </Text>
              <Text variant="caption">{`${pct(s.accuracy)} de acerto · ${s.answered} questões`}</Text>
            </View>
          ))
        )}
      </Card>

      <Card style={styles.card} accessible accessibilityLabel={`Cumprimento das metas: ${goalText}`}>
        <Text variant="heading">Cumprimento das metas</Text>
        <Text variant="body">{goalText}</Text>
        {data.goal.rate !== null ? (
          <Text variant="caption">{`Meta de ${data.goal.goal_minutes} min por dia`}</Text>
        ) : null}
      </Card>
    </>
  );
}

/** Indicadores de todas as matérias matriculadas, no período escolhido na tela. */
export function GlobalOverviewSection({ period }: { period: OverviewPeriod }) {
  const overview = useGlobalOverview(period);
  if (overview.isError && !overview.data) return <ErrorState onRetry={() => overview.refetch()} />;
  if (!overview.data) return <Text>Carregando…</Text>;
  return <Content data={overview.data} />;
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: tokens.space.md },
  half: { flex: 1 },
  card: { gap: tokens.space.sm },
  stats: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.md },
  hardRow: { gap: 2 },
  hardName: { fontSize: 16 },
});
