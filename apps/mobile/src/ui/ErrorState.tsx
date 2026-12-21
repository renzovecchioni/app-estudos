import { StyleSheet, Text, View } from "react-native";

import { Button } from "./Button";
import { useThemedStyles, type Colors } from "./theme";
import { tokens } from "./tokens";

type Props = { message?: string; onRetry: () => void };

export function ErrorState({ message = "Não foi possível carregar.", onRetry }: Props) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.box} accessibilityRole="alert">
      <Text style={styles.text}>{message}</Text>
      <Button label="Tentar de novo" onPress={onRetry} variant="ghost" />
    </View>
  );
}

export function ErrorText({ children }: { children: string | null }) {
  const styles = useThemedStyles(makeStyles);
  if (!children) return null;
  return (
    <Text accessibilityRole="alert" style={styles.error}>
      {children}
    </Text>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    box: { gap: tokens.space.md, padding: tokens.space.lg, alignItems: "stretch" },
    text: { fontFamily: tokens.font.body, fontSize: 16, color: c.ink, textAlign: "center" },
    error: { fontFamily: tokens.font.bodyMedium, fontSize: 14, color: c.danger },
  });
