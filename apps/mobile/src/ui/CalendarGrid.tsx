import { StyleSheet, View } from "react-native";

import type { DayOut } from "@/api/types";

import { Button } from "./Button";
import { Text } from "./Text";
import { useTheme } from "./theme";
import { tokens } from "./tokens";

const MONTHS = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];
const WEEKDAYS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

type Props = {
  year: number;
  /** 1 a 12 */
  month: number;
  /** Só os dias com registro; os demais aparecem vazios. */
  days: DayOut[];
  /** Hoje no fuso do usuário (YYYY-MM-DD): contorno e limite do botão "Próximo mês". */
  today: string;
  onPrev: () => void;
  onNext: () => void;
};

function label(day: number, monthName: string, row: DayOut | undefined, isToday: boolean) {
  const head = `${day} de ${monthName}${isToday ? " (hoje)" : ""}`;
  if (!row || (row.studied_seconds === 0 && row.questions_answered === 0 && !row.active)) {
    return `${head}: sem atividade`;
  }
  const minutes = Math.floor(row.studied_seconds / 60);
  const q = row.questions_answered;
  const text = `${minutes} min estudados, ${q} ${q === 1 ? "questão" : "questões"}`;
  return `${head}: ${text}${row.active ? ", dia ativo" : ""}`;
}

/** Calendário do mês, semanas de domingo a sábado. O estado do dia nunca é só cor: há marcador
 * preenchido e rótulo falado. */
export function CalendarGrid({ year, month, days, today, onPrev, onNext }: Props) {
  const { colors } = useTheme();
  const monthName = MONTHS[month - 1];
  const byDate = new Map(days.map((d) => [d.date, d]));
  const pad = (n: number) => String(n).padStart(2, "0");
  const leading = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const total = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const [ty, tm] = today.split("-").map(Number);
  const isCurrentMonth = year * 12 + month >= ty * 12 + tm;

  const cells: (number | null)[] = [
    ...Array.from({ length: leading }, () => null),
    ...Array.from({ length: total }, (_, i) => i + 1),
  ];

  return (
    <View style={styles.wrap}>
      <View style={styles.head}>
        <Button label="‹" accessibilityLabel="Mês anterior" variant="ghost" onPress={onPrev} />
        <Text variant="heading">{`${monthName} de ${year}`}</Text>
        <Button label="›" accessibilityLabel="Próximo mês" variant="ghost" onPress={onNext} disabled={isCurrentMonth} />
      </View>
      <View style={styles.week}>
        {WEEKDAYS.map((name, i) => (
          <View key={name} style={styles.cell} testID={`weekday-${i}`} accessibilityLabel={name}>
            <Text variant="caption">{name[0].toUpperCase()}</Text>
          </View>
        ))}
      </View>
      <View style={styles.grid}>
        {cells.map((day, i) => {
          if (day === null) return <View key={`b${i}`} style={styles.cell} testID={`blank-${i}`} />;
          const iso = `${year}-${pad(month)}-${pad(day)}`;
          const row = byDate.get(iso);
          const isToday = iso === today;
          return (
            <View key={iso} style={styles.cell} testID={`day-${iso}`} accessible accessibilityLabel={label(day, monthName, row, isToday)}>
              <View
                style={[
                  styles.mark,
                  row?.active && { backgroundColor: colors.ink },
                  isToday && { borderWidth: 2, borderColor: colors.link },
                ]}
              >
                <Text variant="label" style={row?.active ? { color: colors.inverse } : undefined}>
                  {String(day)}
                </Text>
              </View>
            </View>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.sm },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  week: { flexDirection: "row" },
  grid: { flexDirection: "row", flexWrap: "wrap" },
  cell: { width: `${100 / 7}%`, alignItems: "center", paddingVertical: 2 },
  mark: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
});
