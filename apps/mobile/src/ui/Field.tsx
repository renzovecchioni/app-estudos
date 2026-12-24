import { StyleSheet, Text, TextInput, View, type TextInputProps } from "react-native";

import { useTheme, useThemedStyles, type Colors } from "./theme";
import { tokens } from "./tokens";

type Props = Pick<
  TextInputProps,
  "value" | "onChangeText" | "secureTextEntry" | "keyboardType" | "autoCapitalize" | "placeholder" | "maxLength" | "multiline" | "autoFocus"
> & { label: string };

export function Field({ label, ...input }: Props) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.wrap}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        {...input}
        accessibilityLabel={label}
        placeholderTextColor={colors.muted}
        style={styles.input}
      />
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    wrap: { gap: tokens.space.xs },
    label: { fontFamily: tokens.font.bodyMedium, fontSize: 14, color: c.ink },
    input: {
      minHeight: tokens.touch.button,
      borderRadius: tokens.radius.option,
      backgroundColor: c.surface,
      paddingHorizontal: tokens.space.md,
      paddingVertical: tokens.space.sm,
      fontFamily: tokens.font.body,
      fontSize: 16,
      color: c.ink,
    },
  });
