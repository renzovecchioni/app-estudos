import { StyleSheet, View } from "react-native";

import type { RetentionDays } from "@/api/types";
import { Chip } from "@/ui/Chip";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

export const RETENTION_CHOICES: RetentionDays[] = [7, 30, 90];
export const DEFAULT_RETENTION: RetentionDays = 30;

type Props = { value: RetentionDays; onChange: (days: RetentionDays) => void; disabled?: boolean };

/** Por quanto tempo o servidor guarda áudio, transcrição e resumo, a contar do envio. */
export function RetentionPicker({ value, onChange, disabled }: Props) {
  return (
    <View style={styles.wrap}>
      <View style={styles.chips}>
        {RETENTION_CHOICES.map((days) => (
          <Chip
            key={days}
            label={`${days} dias`}
            accessibilityLabel={`Guardar por ${days} dias`}
            active={days === value}
            disabled={disabled}
            onPress={() => onChange(days)}
          />
        ))}
      </View>
      <Text variant="caption">
        Depois desse prazo, contado do envio, o áudio, a transcrição e o resumo são apagados. O que você salvar na matéria
        fica.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.sm },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
});
