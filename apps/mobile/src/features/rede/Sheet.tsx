import type { ReactNode } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";

import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

type Props = {
  visible: boolean;
  onClose: () => void;
  /** Ação em andamento: tocar no fundo e o botão voltar não fecham a folha. */
  locked?: boolean;
  children: ReactNode;
};

/** Folha de baixo para cima (menu, denúncia). O conteúdo e os botões vêm de quem usa. */
export function Sheet({ visible, onClose, locked = false, children }: Props) {
  const { colors } = useTheme();
  const dismiss = () => {
    if (!locked) onClose();
  };
  return (
    <Modal testID="sheet" visible={visible} transparent animationType="slide" onRequestClose={dismiss}>
      <KeyboardAvoidingView
        style={styles.overlay}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Fechar painel"
          accessibilityState={{ disabled: locked }}
          style={styles.backdrop}
          onPress={dismiss}
        />
        <View style={[styles.sheet, { backgroundColor: colors.background }]}>
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            {children}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: "flex-end" },
  backdrop: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "rgba(0,0,0,0.4)" },
  sheet: {
    maxHeight: "85%",
    padding: tokens.space.lg,
    borderTopLeftRadius: tokens.radius.card,
    borderTopRightRadius: tokens.radius.card,
  },
  content: { gap: tokens.space.md },
});
