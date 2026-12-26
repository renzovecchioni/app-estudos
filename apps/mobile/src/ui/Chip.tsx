import { Pressable, StyleSheet, Text } from "react-native";

import { useThemedStyles, type Colors } from "./theme";
import { tokens } from "./tokens";

type Props = {
  label: string;
  active?: boolean;
  onPress?: () => void;
  /** Desligado: não responde ao toque e o leitor de tela anuncia o estado. */
  disabled?: boolean;
  /** Só quando o texto visível se repete e não identifica o chip sozinho. */
  accessibilityLabel?: string;
};

export function Chip({ label, active, onPress, disabled, accessibilityLabel }: Props) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={disabled ? { selected: !!active, disabled: true } : { selected: !!active }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.chip, active && styles.active, disabled && styles.disabled]}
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
    disabled: { opacity: 0.4 },
    label: { fontFamily: tokens.font.bodyMedium, fontSize: 15, color: c.ink },
    activeLabel: { color: c.inverse },
  });
