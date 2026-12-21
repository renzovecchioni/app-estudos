import { StyleSheet, View, type ViewProps } from "react-native";

import { useTheme } from "./theme";
import { tokens } from "./tokens";

type Props = ViewProps & { color?: string };

/** Sem `color`, usa a superfície do tema. Texto sobre cartão pastel usa `onPastel`. */
export function Card({ color, style, ...rest }: Props) {
  const { colors } = useTheme();
  return <View {...rest} style={[styles.card, { backgroundColor: color ?? colors.surface }, style]} />;
}

const styles = StyleSheet.create({
  card: { borderRadius: tokens.radius.card, padding: tokens.space.lg },
});
