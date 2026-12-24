import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { Button } from "@/ui/Button";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

type Props = {
  label: string;
  /** Para distinguir botões iguais numa lista ("Apagar canal geral"). */
  accessibilityLabel?: string;
  /** A pergunta que o segundo toque responde. */
  question: string;
  confirmLabel: string;
  busy?: boolean;
  onConfirm: () => void;
};

/**
 * Ação que não se desfaz: o primeiro toque só mostra a pergunta; só o segundo executa. Confirmar
 * fecha o painel na hora, e quem chama mostra o resultado (ou o erro) e decide se oferece de novo.
 */
export function TwoTapButton({ label, accessibilityLabel, question, confirmLabel, busy, onConfirm }: Props) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <Button
        label={label}
        accessibilityLabel={accessibilityLabel}
        variant="ghost"
        disabled={busy}
        onPress={() => setAsking(true)}
      />
    );
  }
  return (
    <View style={styles.box}>
      <Text variant="label">{question}</Text>
      <Button
        label={confirmLabel}
        disabled={busy}
        onPress={() => {
          setAsking(false);
          onConfirm();
        }}
      />
      <Button label="Cancelar" variant="ghost" onPress={() => setAsking(false)} />
    </View>
  );
}

const styles = StyleSheet.create({ box: { gap: tokens.space.sm } });
