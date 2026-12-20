import { StyleSheet, View, type ViewProps } from "react-native";

import { tokens } from "./tokens";

type Props = ViewProps & { color?: string };

export function Card({ color = tokens.colors.surface, style, ...rest }: Props) {
  return <View {...rest} style={[styles.card, { backgroundColor: color }, style]} />;
}

const styles = StyleSheet.create({
  card: { borderRadius: tokens.radius.card, padding: tokens.space.lg },
});
