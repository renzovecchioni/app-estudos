import { Sparkles } from "lucide-react-native";
import { StyleSheet, View } from "react-native";

import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

export const AI_BADGE_LABEL = "Gerado por IA";

/**
 * Selo de toda saída de IA. O estado vai no texto e no ícone, nunca só na cor; texto escuro
 * (`onPastel`) sobre pastel, com contraste de pelo menos 4,5:1 nos dois temas.
 */
export function AiBadge() {
  const { colors } = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={AI_BADGE_LABEL}
      style={[styles.badge, { backgroundColor: colors.pastel.lilac }]}
    >
      <Sparkles size={14} color={colors.onPastel} strokeWidth={2} />
      <Text variant="label" tone="onPastel">
        {AI_BADGE_LABEL}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: tokens.space.xs,
    paddingHorizontal: tokens.space.sm,
    paddingVertical: tokens.space.xs,
    borderRadius: tokens.radius.pill,
  },
});
