import { useState } from "react";
import { StyleSheet } from "react-native";

import { aiErrorMessage, useConsent, useDeleteAiData, useRevokeConsent } from "@/api/ai";
import { useMe } from "@/api/productivity";
import { BackToHub } from "@/features/ia/BackToHub";
import { HistoryToggle } from "@/features/ia/HistoryToggle";
import { TwoTapButton } from "@/features/ia/TwoTapButton";
import { formatDateTimeIn } from "@/lib/date";
import { Card } from "@/ui/Card";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

export default function PrivacidadeScreen() {
  const consent = useConsent();
  const me = useMe();
  const revoke = useRevokeConsent();
  const wipe = useDeleteAiData();
  const [error, setError] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);
  const timezone = me.data?.timezone;

  if (consent.isError)
    return (
      <Screen>
        <BackToHub />
        <Text variant="title">Privacidade e dados</Text>
        <ErrorState message={aiErrorMessage(consent.error, { timezone }).text} onRetry={() => consent.refetch()} />
      </Screen>
    );
  if (!consent.data)
    return (
      <Screen>
        <BackToHub />
        <Text variant="title">Privacidade e dados</Text>
        <Text>Carregando…</Text>
      </Screen>
    );
  const data = consent.data;

  async function run(action: () => Promise<unknown>, onDone?: () => void) {
    setError(null);
    setDeleted(false);
    try {
      await action();
      onDone?.();
    } catch (e) {
      setError(aiErrorMessage(e, { timezone }).text);
    }
  }

  return (
    <Screen scroll>
      <BackToHub />
      <Text variant="title">Privacidade e dados</Text>

      <Card style={styles.card}>
        <Text variant="heading">Consentimento</Text>
        {data.accepted ? (
          <>
            <Text>
              {data.accepted_at
                ? `Consentimento ativo desde ${formatDateTimeIn(data.accepted_at, timezone).split(" às ")[0]}.`
                : "Consentimento ativo."}
            </Text>
            <Text variant="caption">
              Revogar bloqueia novos usos da IA e não apaga o que você já criou. Para apagar, use a opção
              abaixo.
            </Text>
            <HistoryToggle consent={data} />
            <TwoTapButton
              label="Revogar consentimento"
              confirmLabel="Confirmar revogação"
              disabled={revoke.isPending}
              onConfirm={() => void run(() => revoke.mutateAsync())}
            />
          </>
        ) : (
          <Text>O consentimento não está ativo.</Text>
        )}
      </Card>

      <Card style={styles.card}>
        <Text variant="heading">Seus dados de IA</Text>
        <Text>
          Apaga conversas, materiais gerados e gravações de aula, com áudios e transcrições. Não dá para
          desfazer.
        </Text>
        <Text variant="caption">
          O que você já salvou nas matérias ou publicou na Rede continua. O consentimento e as preferências
          também ficam; o registro de uso guarda só números (sem textos).
        </Text>
        <TwoTapButton
          label="Apagar meus dados de IA"
          confirmLabel="Confirmar exclusão"
          disabled={wipe.isPending}
          onConfirm={() => void run(() => wipe.mutateAsync(), () => setDeleted(true))}
        />
        {deleted ? <Text accessibilityRole="alert">Seus dados de IA foram apagados.</Text> : null}
      </Card>

      <ErrorText>{error}</ErrorText>
    </Screen>
  );
}

const styles = StyleSheet.create({ card: { gap: tokens.space.md } });
