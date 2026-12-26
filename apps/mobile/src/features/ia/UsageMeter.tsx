import { StyleSheet, View } from "react-native";

import type { AiMeter } from "@/api/types";
import { formatDateTimeIn } from "@/lib/date";
import { formatInt } from "@/lib/format";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

type Props = { label: string; meter: AiMeter; timezone?: string };

/** Quanto da cota foi usado, o limite e quando renova. Esgotada, diz em texto: não só pela barra. */
export function UsageMeter({ label, meter, timezone }: Props) {
  const { colors } = useTheme();
  const full = meter.limit > 0 && meter.used >= meter.limit;
  const pct = meter.limit > 0 ? Math.min(100, Math.round((meter.used / meter.limit) * 100)) : 0;
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: meter.limit, now: Math.min(meter.used, meter.limit) }}
      style={styles.box}
    >
      <View style={styles.row}>
        <Text variant="label">{label}</Text>
        <Text variant="label">{`${formatInt(meter.used)} de ${formatInt(meter.limit)}`}</Text>
      </View>
      <View style={[styles.track, { backgroundColor: colors.border }]}>
        <View
          style={[styles.fill, { width: `${pct}%`, backgroundColor: full ? colors.chart.wrong : colors.chart.bar }]}
        />
      </View>
      {full ? (
        <Text variant="label" style={{ color: colors.danger }}>
          Limite atingido
        </Text>
      ) : null}
      <Text variant="caption">{`Renova em ${formatDateTimeIn(meter.resets_at, timezone)}`}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: tokens.space.xs },
  row: { flexDirection: "row", justifyContent: "space-between", gap: tokens.space.sm },
  track: { height: 8, borderRadius: tokens.radius.pill, overflow: "hidden" },
  fill: { height: 8, borderRadius: tokens.radius.pill },
});
