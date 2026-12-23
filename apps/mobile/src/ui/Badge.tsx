import { StyleSheet, View } from "react-native";

import { Text } from "./Text";
import { useTheme } from "./theme";
import { tokens } from "./tokens";

type Tone = "neutral" | "info" | "warning" | "success";

const PASTEL = { neutral: "lilac", info: "blue", warning: "yellow", success: "mint" } as const;

/** Etiqueta de texto (tipo do post, "Em análise", "Solução aceita"): pastel com texto escuro. */
export function Badge({ label, tone = "neutral" }: { label: string; tone?: Tone }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.badge, { backgroundColor: colors.pastel[PASTEL[tone]] }]}>
      <Text variant="label" tone="onPastel">
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    alignSelf: "flex-start",
    paddingHorizontal: tokens.space.sm,
    paddingVertical: tokens.space.xs,
    borderRadius: tokens.radius.pill,
  },
});
