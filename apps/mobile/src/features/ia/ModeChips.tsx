import { ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";

import { Chip } from "@/ui/Chip";
import { tokens } from "@/ui/tokens";

import { MODE_CHIPS, type ChipMode } from "./tutor";

type Props = {
  disabled: boolean;
  /** Pede a resposta nesse modo. O pai decide o texto e o nível da dica. */
  onPick: (mode: ChipMode) => void;
};

/** Atalhos de modo. Tocar envia na hora, com o texto do campo ou, se vazio, um pedido pronto. */
export function ModeChips({ disabled, onPick }: Props) {
  // Em tela larga (tablet, web com mouse) os atalhos quebram de linha; no celular rolam de lado, para não
  // tirar altura da conversa.
  const wide = useWindowDimensions().width >= 600;
  const chips = MODE_CHIPS.map((chip) => (
    <Chip key={chip.mode} label={chip.label} disabled={disabled} onPress={() => onPick(chip.mode)} />
  ));
  if (wide) {
    return (
      <View accessibilityLabel="Modos de resposta" style={[styles.row, styles.wrap]}>
        {chips}
      </View>
    );
  }
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      accessibilityLabel="Modos de resposta"
      contentContainerStyle={styles.row}
      style={styles.scroll}
    >
      {chips}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0 },
  row: { gap: tokens.space.sm, paddingHorizontal: tokens.space.md },
  wrap: { flexDirection: "row", flexWrap: "wrap" },
});
