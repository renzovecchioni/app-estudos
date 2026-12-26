import { StyleSheet, View } from "react-native";

import type { LearningStyle } from "@/api/types";
import { Chip } from "@/ui/Chip";
import { tokens } from "@/ui/tokens";

/** Os valores e a ordem são os da API (`LearningStyle`); o rótulo é só da tela. */
export const STYLE_OPTIONS: { value: LearningStyle; label: string }[] = [
  { value: "concise", label: "Direto ao ponto" },
  { value: "deep", label: "Aprofundado" },
  { value: "proofs", label: "Com demonstrações" },
  { value: "examples", label: "Com exemplos" },
  { value: "visual", label: "Visual (esquemas)" },
  { value: "commented", label: "Passo a passo comentado" },
];

type Props = { value: LearningStyle[]; onChange: (next: LearningStyle[]) => void };

/** Escolha múltipla. A seleção volta sempre na ordem de `STYLE_OPTIONS`, igual ao que a API devolve. */
export function StylePicker({ value, onChange }: Props) {
  function toggle(style: LearningStyle) {
    const next = value.includes(style) ? value.filter((s) => s !== style) : [...value, style];
    onChange(STYLE_OPTIONS.map((o) => o.value).filter((s) => next.includes(s)));
  }
  return (
    <View style={styles.wrap}>
      {STYLE_OPTIONS.map(({ value: style, label }) => {
        const on = value.includes(style);
        // O "✓" garante que o estado não dependa só da cor do chip.
        return (
          <Chip
            key={style}
            label={on ? `✓ ${label}` : label}
            accessibilityLabel={label}
            active={on}
            onPress={() => toggle(style)}
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({ wrap: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm } });
