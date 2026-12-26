import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { aiErrorMessage, useUpdateRecording } from "@/api/ai";
import type { RecordingOut, RetentionDays } from "@/api/types";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { retentionText } from "./recordingText";
import { RetentionPicker } from "./RetentionPicker";

const DAY_MS = 86_400_000;

/**
 * O servidor move a data de exclusão pela diferença entre os prazos (a contagem é do envio do áudio), e a
 * limpeza apaga tudo o que já venceu. Encurtar além do que já passou apagaria a gravação na hora.
 */
const expiresAlready = (r: RecordingOut, days: RetentionDays): boolean =>
  r.delete_after !== null && Date.parse(r.delete_after) + (days - r.retention_days) * DAY_MS <= Date.now();

/** Por quanto tempo a gravação fica guardada e até quando; trocar o prazo move a data de exclusão. */
export function RetentionSection({ recording, timezone }: { recording: RecordingOut; timezone?: string }) {
  const update = useUpdateRecording(recording.id);
  const [confirming, setConfirming] = useState<RetentionDays | null>(null);
  const choose = (days: RetentionDays) => {
    if (days === recording.retention_days) return;
    if (expiresAlready(recording, days)) setConfirming(days);
    else update.mutate({ retention_days: days });
  };
  return (
    <View style={styles.wrap}>
      <Text variant="heading" accessibilityRole="header">
        Retenção
      </Text>
      <Text variant="label" accessibilityLiveRegion="polite">
        {retentionText(recording, timezone)}
      </Text>
      <RetentionPicker value={recording.retention_days} disabled={update.isPending} onChange={choose} />
      {confirming !== null ? (
        <Card style={styles.confirm} accessibilityRole="alert">
          <Text variant="label">{`O prazo de ${confirming} dias já passou para esta gravação.`}</Text>
          <Text>
            O áudio, a transcrição e o resumo serão apagados agora (na próxima limpeza do servidor). O que você já salvou
            na matéria fica.
          </Text>
          <Button
            label="Apagar agora"
            disabled={update.isPending}
            onPress={() => {
              update.mutate({ retention_days: confirming });
              setConfirming(null);
            }}
          />
          <Button label="Manter o prazo atual" variant="ghost" onPress={() => setConfirming(null)} />
        </Card>
      ) : null}
      <ErrorText>{update.isError ? aiErrorMessage(update.error, { timezone }).text : null}</ErrorText>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.sm },
  confirm: { gap: tokens.space.sm },
});
