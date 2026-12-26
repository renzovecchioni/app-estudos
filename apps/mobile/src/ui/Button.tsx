import { Pressable, StyleSheet, Text } from "react-native";

import { useThemedStyles } from "./theme";
import { tokens } from "./tokens";

type Props = {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  variant?: "primary" | "ghost";
  /** Só quando o rótulo visível não basta para distinguir botões iguais numa lista. */
  accessibilityLabel?: string;
  /** Botão que abre e fecha algo (resposta, seção): o estado vai ao leitor de tela, além do texto. */
  expanded?: boolean;
};

export function Button({ label, onPress, disabled, variant = "primary", accessibilityLabel, expanded }: Props) {
  const styles = useThemedStyles(makeStyles);
  const primary = variant === "primary";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={expanded === undefined ? { disabled: !!disabled } : { disabled: !!disabled, expanded }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.base,
        primary ? styles.primary : styles.ghost,
        disabled && styles.disabled,
        pressed && styles.pressed,
      ]}
    >
      <Text style={[styles.label, !primary && styles.ghostLabel]}>{label}</Text>
    </Pressable>
  );
}

const makeStyles = (c: import("./theme").Colors) =>
  StyleSheet.create({
    base: {
      minHeight: tokens.touch.button,
      borderRadius: tokens.radius.pill,
      paddingHorizontal: tokens.space.lg,
      alignItems: "center",
      justifyContent: "center",
    },
    primary: { backgroundColor: c.ink },
    ghost: { backgroundColor: c.surface },
    disabled: { opacity: 0.4 },
    pressed: { opacity: 0.85 },
    label: { color: c.inverse, fontFamily: tokens.font.bodyBold, fontSize: 16 },
    ghostLabel: { color: c.ink },
  });
