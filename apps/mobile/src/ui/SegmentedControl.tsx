import { Pressable, StyleSheet, View } from "react-native";

import { Text } from "./Text";
import { useThemedStyles, type Colors } from "./theme";
import { tokens } from "./tokens";

type Props<T extends string> = {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
};

export function SegmentedControl<T extends string>({ options, value, onChange }: Props<T>) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.row} accessibilityRole="tablist">
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => onChange(o.value)}
            style={[styles.item, selected && styles.selected]}
          >
            <Text variant="label" style={selected ? styles.selectedLabel : undefined}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    row: {
      flexDirection: "row",
      backgroundColor: c.surface,
      borderRadius: tokens.radius.pill,
      padding: 4,
      gap: 4,
    },
    item: {
      flex: 1,
      minHeight: tokens.touch.min - 8,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: tokens.radius.pill,
    },
    selected: { backgroundColor: c.ink },
    selectedLabel: { color: c.inverse },
  });
