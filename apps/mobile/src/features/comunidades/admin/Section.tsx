import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

/** Um bloco da tela de administração: título e conteúdo. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text variant="heading" accessibilityRole="header">
        {title}
      </Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({ section: { gap: tokens.space.sm } });
