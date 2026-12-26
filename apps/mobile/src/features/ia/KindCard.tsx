import { Check } from "lucide-react-native";
import { Pressable, StyleSheet, View } from "react-native";

import { Card } from "@/ui/Card";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import type { KindInfo } from "./generation";

type Props = { info: KindInfo; selected: boolean; onPress: () => void; color: string };

/**
 * Um dos sete tipos de material. Escolhido, ganha borda grossa e o texto "Selecionado" além do estado
 * de acessibilidade: o estado nunca fica só na cor. Texto sobre o pastel é sempre `onPastel`.
 */
export function KindCard({ info, selected, onPress, color }: Props) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={info.title}
      accessibilityHint={info.description}
      accessibilityState={{ selected }}
      onPress={onPress}
    >
      <Card
        color={color}
        style={[styles.card, { borderColor: selected ? colors.onPastel : "transparent" }]}
      >
        <View style={styles.head}>
          <Text variant="heading" tone="onPastel" style={styles.title}>
            {info.title}
          </Text>
          {selected ? <Check size={20} color={colors.onPastel} strokeWidth={2.5} /> : null}
        </View>
        <Text tone="onPastelMuted">{info.description}</Text>
        {selected ? (
          <Text variant="label" tone="onPastel">
            Selecionado
          </Text>
        ) : null}
      </Card>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { gap: tokens.space.xs, borderWidth: 3, padding: tokens.space.md },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: tokens.space.sm },
  title: { flexShrink: 1 },
});
