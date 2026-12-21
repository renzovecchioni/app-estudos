import { Pressable, StyleSheet, Text } from "react-native";

import { useThemedStyles, type Colors } from "./theme";
import { tokens } from "./tokens";

type Props = {
  label: string;
  active?: boolean;
  onPress?: () => void;
  /** Só quando o texto visível se repete e não identifica o chip sozinho. */
  accessibilityLabel?: string;
};

export function Chip({ label, active, onPress, accessibilityLabel }: Props) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected: !!active }}
      onPress={onPress}
      style={[styles.chip, active && styles.active]}
    >
      <Text style={[styles.label, active && styles.activeLabel]}>{label}</Text>
    </Pressable>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    chip: {
      minHeight: tokens.touch.min,
      paddingHorizontal: tokens.space.md,
      borderRadius: tokens.radius.pill,
      backgroundColor: c.surface,
      justifyContent: "center",
    },
    active: { backgroundColor: c.ink },
    label: { fontFamily: tokens.font.bodyMedium, fontSize: 15, color: c.ink },
    activeLabel: { color: c.inverse },
  });
