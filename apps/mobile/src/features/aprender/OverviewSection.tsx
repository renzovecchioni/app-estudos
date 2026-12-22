import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { useOverview } from "@/api/learn";
import type { OverviewPeriod, SubjectOverview } from "@/api/types";
import { formatDuration } from "@/lib/format";
import { BarChart } from "@/ui/BarChart";
import { BarList } from "@/ui/BarList";
import { Card } from "@/ui/Card";
import { Chip } from "@/ui/Chip";
import { DonutChart } from "@/ui/DonutChart";
import { ErrorState } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

export const PERIODS: { value: OverviewPeriod; label: string }[] = [
  { value: "week", label: "Semana" },
  { value: "month", label: "Mês" },
  { value: "all", label: "Tudo" },
];

const WEEKDAYS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
export const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)}%`);

/** Rótulo do eixo: dia da semana (7 dias), `dd/MM` (30 dias) ou `MM/AA` (meses). */
export function pointLabel(date: string, granularity: "day" | "month", total: number): string {
  const [y, m, d] = date.split("-").map(Number);
  if (granularity === "month") return `${String(m).padStart(2, "0")}/${String(y % 100).padStart(2, "0")}`;
  if (total <= 7) return WEEKDAYS[new Date(y, m - 1, d).getDay()];
  return `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}`;
}

export function Stat({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.stat} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text variant="heading">{value}</Text>
      <Text variant="caption">{label}</Text>
    </View>
  );
}

function Content({ data }: { data: SubjectOverview }) {
  const { points, granularity } = data.series;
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
        <Text variant="heading">Desempenho por assunto</Text>
        <BarList
          items={data.topics.map((t) => ({
            label: t.name,
            value: t.accuracy,
            detail:
              t.accuracy === null
                ? undefined
                : t.progress === null
                  ? pct(t.accuracy)
                  : `${pct(t.accuracy)} · progresso ${pct(t.progress)}`,
          }))}
          emptyMessage="Esta matéria ainda não tem assuntos."
        />
      </Card>
    </>
  );
}

export function OverviewSection({ subjectId }: { subjectId: string }) {
  const [period, setPeriod] = useState<OverviewPeriod>("week");
  const overview = useOverview(subjectId, period);

  if (overview.isError && !overview.data) return <ErrorState onRetry={() => overview.refetch()} />;

  return (
    <View style={styles.wrap}>
      <View style={styles.chips}>
        {PERIODS.map((p) => (
          <Chip key={p.value} label={p.label} active={p.value === period} onPress={() => setPeriod(p.value)} />
        ))}
      </View>
      {overview.data ? <Content data={overview.data} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.md },
  chips: { flexDirection: "row", gap: tokens.space.sm },
  row: { flexDirection: "row", gap: tokens.space.md },
  half: { flex: 1 },
  card: { gap: tokens.space.sm },
  stats: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.md },
  stat: { minWidth: "28%", gap: 2 },
});
