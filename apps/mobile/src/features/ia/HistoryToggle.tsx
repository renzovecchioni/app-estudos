import { useEffect, useState } from "react";
import { StyleSheet, Switch, View } from "react-native";

import { aiErrorMessage, useAcceptConsent } from "@/api/ai";
import { useMe } from "@/api/productivity";
import type { AiConsent } from "@/api/types";
import { ADULT_ONLY_TEXT } from "@/lib/participation";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

export const HISTORY_LABEL = "Usar meu histórico de erros";

type SwitchProps = { value: boolean; onChange: (on: boolean) => void; canUse: boolean };

/** Interruptor do histórico, só visual. Para menor restrito ou sem data de nascimento não há interruptor. */
export function HistorySwitch({ value, onChange, canUse }: SwitchProps) {
  if (!canUse) return <Text variant="caption">{ADULT_ONLY_TEXT}</Text>;
  return (
    <View style={styles.box}>
      <View style={styles.row}>
        <Text style={styles.grow}>{HISTORY_LABEL}</Text>
        <Switch accessibilityLabel={HISTORY_LABEL} value={value} onValueChange={onChange} />
      </View>
      <Text variant="caption">
        Opcional. Envia à IA os assuntos em que você mais erra e alguns enunciados de erros recentes, para ela
        ajudar melhor. Você pode desligar quando quiser.
      </Text>
    </View>
  );
}

/**
 * Liga ou desliga o histórico de quem JÁ aceitou. O PUT é o do aceite; se a API recusar (403), o
 * interruptor volta e a mensagem aparece.
 */
export function HistoryToggle({ consent }: { consent: AiConsent }) {
  const accept = useAcceptConsent();
  const me = useMe();
  const [value, setValue] = useState(consent.use_history);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setValue(consent.use_history), [consent.use_history]);

  async function change(on: boolean) {
    setError(null);
    setValue(on);
    try {
      await accept.mutateAsync(on);
    } catch (e) {
      setValue(!on);
      setError(aiErrorMessage(e, { timezone: me.data?.timezone }).text);
    }
  }

  return (
    <View style={styles.box}>
      <HistorySwitch value={value} onChange={(on) => void change(on)} canUse={consent.can_use_history} />
      <ErrorText>{error}</ErrorText>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: tokens.space.sm },
  row: { flexDirection: "row", alignItems: "center", gap: tokens.space.md },
  grow: { flex: 1 },
});
