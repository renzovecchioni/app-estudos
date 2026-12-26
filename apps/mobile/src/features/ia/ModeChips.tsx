import { ScrollView, StyleSheet } from "react-native";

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
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      accessibilityLabel="Modos de resposta"
      contentContainerStyle={styles.row}
      style={styles.scroll}
    >
      {MODE_CHIPS.map((chip) => (
        <Chip key={chip.mode} label={chip.label} disabled={disabled} onPress={() => onPick(chip.mode)} />
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0 },
  row: { gap: tokens.space.sm, paddingHorizontal: tokens.space.md },
});
