import { StyleSheet, View } from "react-native";

import { Text } from "./Text";
import { subjectColor } from "./subjectColor";

/** Iniciais num círculo pastel (sem foto: upload de imagem de perfil não existe ainda). */
export function Avatar({ name, size }: { name: string; size: number }) {
  const initials = name
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join("");
  return (
    <View
      accessibilityLabel={`Iniciais de ${name}`}
      style={[
        styles.circle,
        { width: size, height: size, borderRadius: size / 2, backgroundColor: subjectColor(name).bg },
      ]}
    >
      <Text variant="heading" tone="onPastel" style={{ fontSize: size * 0.4 }}>
        {initials || "?"}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  circle: { alignItems: "center", justifyContent: "center" },
});
