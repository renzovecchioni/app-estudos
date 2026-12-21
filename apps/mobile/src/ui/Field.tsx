import { StyleSheet, Text, TextInput, View, type TextInputProps } from "react-native";

import { tokens } from "./tokens";

type Props = Pick<
  TextInputProps,
  "value" | "onChangeText" | "secureTextEntry" | "keyboardType" | "autoCapitalize" | "placeholder" | "maxLength" | "multiline"
> & { label: string };

export function Field({ label, ...input }: Props) {
  return (
    <View style={styles.wrap}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        {...input}
        accessibilityLabel={label}
        placeholderTextColor="#8A8A84"
        style={styles.input}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.xs },
  label: { fontFamily: tokens.font.bodyMedium, fontSize: 14, color: tokens.colors.ink },
  input: {
    minHeight: tokens.touch.button,
    borderRadius: tokens.radius.option,
    backgroundColor: tokens.colors.surface,
    paddingHorizontal: tokens.space.md,
    paddingVertical: tokens.space.sm,
    fontFamily: tokens.font.body,
    fontSize: 16,
    color: tokens.colors.ink,
  },
});
