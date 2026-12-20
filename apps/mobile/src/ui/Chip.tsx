import { Pressable, StyleSheet, Text } from "react-native";

import { tokens } from "./tokens";

type Props = { label: string; active?: boolean; onPress?: () => void };

export function Chip({ label, active, onPress }: Props) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: !!active }}
      onPress={onPress}
      style={[styles.chip, active && styles.active]}
    >
      <Text style={[styles.label, active && styles.activeLabel]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    minHeight: tokens.touch.min,
    paddingHorizontal: tokens.space.md,
    borderRadius: tokens.radius.pill,
    backgroundColor: tokens.colors.surface,
    justifyContent: "center",
  },
  active: { backgroundColor: tokens.colors.ink },
  label: { fontFamily: tokens.font.bodyMedium, fontSize: 15, color: tokens.colors.ink },
  activeLabel: { color: "#FFFFFF" },
});
