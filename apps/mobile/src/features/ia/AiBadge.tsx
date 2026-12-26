import { Sparkles } from "lucide-react-native";
import { StyleSheet, View } from "react-native";

import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

export const AI_BADGE_LABEL = "Gerado por IA";

/**
 * Selo de toda saída de IA. O estado vai no texto e no ícone, nunca só na cor; texto escuro
 * (`onPastel`) sobre pastel, com contraste de pelo menos 4,5:1 nos dois temas. `label` só muda o
 * texto (ex.: "Contém conteúdo gerado por IA" numa publicação da Rede); o padrão é o selo da resposta.
 */
export function AiBadge({ label = AI_BADGE_LABEL }: { label?: string }) {
  const { colors } = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={label}
      style={[styles.badge, { backgroundColor: colors.pastel.lilac }]}
    >
      <Sparkles size={14} color={colors.onPastel} strokeWidth={2} />
      <Text variant="label" tone="onPastel">
        {label}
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
