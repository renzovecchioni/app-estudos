import { StyleSheet, View } from "react-native";

import { Text } from "./Text";
import { useTheme } from "./theme";
import { tokens } from "./tokens";

type Props = {
  points: { label: string; value: number }[];
  format: (v: number) => string;
  emptyMessage: string;
};

const AREA_HEIGHT = 96;

export function BarChart({ points, format, emptyMessage }: Props) {
  const { colors } = useTheme();
  const max = Math.max(0, ...points.map((p) => p.value));
  if (max <= 0) {
    return (
      <Text variant="caption" style={styles.empty}>
        {emptyMessage}
      </Text>
    );
  }
  // Com muitos pontos só alguns rótulos cabem lado a lado.
  const step = points.length <= 7 ? 1 : Math.ceil(points.length / 6);
  const summary = points.map((p) => `${p.label} ${format(p.value)}`).join(", ");
  return (
    <View accessible accessibilityLabel={summary}>
      <View style={styles.bars}>
        {points.map((p, i) => (
          <View key={`${p.label}-${i}`} style={styles.col}>
            <View
              testID={p.value > 0 ? "bar" : undefined}
              style={{
                height: Math.max(p.value > 0 ? 3 : 0, (p.value / max) * AREA_HEIGHT),
                backgroundColor: colors.chart.bar,
                borderRadius: 3,
                width: "70%",
              }}
            />
          </View>
        ))}
      </View>
      <View style={[styles.axis, { borderTopColor: colors.border }]}>
        {points.map((p, i) => (
          <View key={`${p.label}-${i}`} style={styles.col}>
            {i % step === 0 && (
              <Text variant="caption" numberOfLines={1} style={styles.tick}>
                {p.label}
              </Text>
            )}
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  empty: { paddingVertical: tokens.space.md },
  bars: { flexDirection: "row", alignItems: "flex-end", height: AREA_HEIGHT, gap: 2 },
  axis: { flexDirection: "row", gap: 2, borderTopWidth: StyleSheet.hairlineWidth, marginTop: 2 },
  col: { flex: 1, alignItems: "center", overflow: "visible" },
  tick: { fontSize: 11, textAlign: "center" },
});
