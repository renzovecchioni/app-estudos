import { StyleSheet, View } from "react-native";

import { Text } from "./Text";
import { useTheme } from "./theme";
import { tokens } from "./tokens";

type Item = { label: string; value: number | null; detail?: string };
type Props = { items: Item[]; emptyMessage: string };

export function BarList({ items, emptyMessage }: Props) {
  const { colors } = useTheme();
  if (items.length === 0) {
    return (
      <Text variant="caption" style={styles.empty}>
        {emptyMessage}
      </Text>
    );
  }
  return (
    <View style={styles.list}>
      {items.map((item, i) => {
        const filled = item.value === null ? 0 : Math.min(Math.max(item.value, 0), 1);
        return (
          <View key={`${item.label}-${i}`} style={styles.item}>
            <View style={styles.head}>
              <Text variant="label" style={styles.label} numberOfLines={2}>
                {item.label}
              </Text>
              {item.value === null ? (
                <Text variant="caption">sem dados</Text>
              ) : (
                <Text variant="caption">{item.detail ?? `${Math.round(filled * 100)}%`}</Text>
              )}
            </View>
            <View style={[styles.track, { backgroundColor: colors.surface }]}>
              <View
                style={[
                  styles.fill,
                  { width: `${filled * 100}%`, backgroundColor: colors.chart.bar },
                ]}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  empty: { paddingVertical: tokens.space.md },
  list: { gap: tokens.space.md },
  item: { gap: 4 },
  head: { flexDirection: "row", justifyContent: "space-between", gap: tokens.space.sm },
  label: { flex: 1 },
  track: { height: 8, borderRadius: 4, overflow: "hidden" },
  fill: { height: 8, borderRadius: 4 },
});
