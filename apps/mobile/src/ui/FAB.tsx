import { Plus } from "lucide-react-native";
import { Pressable, StyleSheet } from "react-native";

import { useTheme } from "./theme";

const SIZE = 56;

/** Botão flutuante no canto inferior direito do pai (que precisa ocupar a tela). Só ícone: o rótulo é para leitor de tela. */
export function FAB({ label, onPress }: { label: string; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.fab, { backgroundColor: colors.ink }, pressed && styles.pressed]}
    >
      <Plus size={28} color={colors.inverse} strokeWidth={2.5} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fab: {
    position: "absolute",
    right: 24,
    bottom: 24,
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    alignItems: "center",
    justifyContent: "center",
    elevation: 4,
    shadowColor: "#000",
    shadowOpacity: 0.25,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
  },
  pressed: { opacity: 0.85 },
});
