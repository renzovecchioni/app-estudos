import type { LucideIcon } from "lucide-react-native";
import { StyleSheet, View } from "react-native";

import { Text } from "./Text";
import { useTheme } from "./theme";
import { tokens } from "./tokens";

type Props = { title: string; message: string; icon?: LucideIcon };

/** Estado vazio ou "em construção": só informa, nunca oferece ação. */
export function EmptyState({ title, message, icon: Icon }: Props) {
  const { colors } = useTheme();
  return (
    <View accessibilityRole="summary" style={styles.box}>
      {Icon ? <Icon size={40} color={colors.muted} strokeWidth={1.75} /> : null}
      <Text variant="heading" style={styles.center}>
        {title}
      </Text>
      <Text tone="muted" style={styles.center}>
        {message}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: "center", gap: tokens.space.sm, padding: tokens.space.xl },
  center: { textAlign: "center" },
});
