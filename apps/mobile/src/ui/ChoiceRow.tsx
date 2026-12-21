import { Check, X } from "lucide-react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useTheme, useThemedStyles, type Colors } from "./theme";
import { tokens } from "./tokens";

export type ChoiceState = "idle" | "selected" | "right" | "wrong";

type Props = {
  letter: string;
  text: string;
  state: ChoiceState;
  onPress?: () => void;
  disabled?: boolean;
};

const RESULT_WORD = { right: "Certo", wrong: "Errado" } as const;

export function ChoiceRow({ letter, text, state, onPress, disabled }: Props) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const word = state === "right" || state === "wrong" ? RESULT_WORD[state] : null;
  const tone = state === "right" ? colors.right : state === "wrong" ? colors.wrong : null;
  const Icon = state === "right" ? Check : X;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={word ? `${word}: alternativa ${letter}, ${text}` : `Alternativa ${letter}, ${text}`}
      accessibilityState={{ selected: state === "selected", disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.row,
        state === "selected" && styles.selected,
        tone && { backgroundColor: tone.bg },
      ]}
    >
      <View style={[styles.letter, tone && { borderColor: tone.fg }]}>
        {tone ? (
          <Icon size={16} color={tone.fg} strokeWidth={3} />
        ) : (
          <Text style={styles.letterText}>{letter}</Text>
        )}
      </View>
      <Text style={[styles.text, tone && { color: tone.fg }]}>{text}</Text>
    </Pressable>
  );
}

const makeStyles = (c: Colors) => StyleSheet.create({
  row: {
    minHeight: tokens.touch.button,
    flexDirection: "row",
    alignItems: "center",
    gap: tokens.space.md,
    padding: tokens.space.md,
    borderRadius: tokens.radius.option,
    backgroundColor: c.surface,
    borderWidth: 2,
    borderColor: "transparent",
  },
  selected: { borderColor: c.ink },
  letter: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: c.border,
    alignItems: "center",
    justifyContent: "center",
  },
  letterText: { fontFamily: tokens.font.bodyBold, fontSize: 14, color: c.ink },
  text: { flex: 1, fontFamily: tokens.font.bodyMedium, fontSize: 16, color: c.ink },
});
