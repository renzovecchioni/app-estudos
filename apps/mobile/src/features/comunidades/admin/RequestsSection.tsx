import { ActivityIndicator, StyleSheet, View } from "react-native";

import { useAnswerRequest, useRequests } from "@/api/communities";
import { listErrorMessage } from "@/features/rede/PostList";
import { Button } from "@/ui/Button";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { adminErrorMessage } from "../errors";
import { PersonRow, personName } from "./PersonRow";
import { Section } from "./Section";
import { useGuard } from "./useGuard";

/** Fila de pedidos de entrada de uma comunidade pública com aprovação: aceitar ou recusar. */
export function RequestsSection({ communityId }: { communityId: string }) {
  const { colors } = useTheme();
  const requests = useRequests(communityId);
  const answer = useAnswerRequest();
  const guard = useGuard();

  let body;
  if (requests.isPending) {
    body = (
      <View style={styles.center}>
        <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel="Carregando pedidos" color={colors.ink} />
      </View>
    );
  } else if (requests.isError) {
    body = <ErrorState message={listErrorMessage(requests.error)} onRetry={() => requests.refetch()} />;
  } else if (requests.data.length === 0) {
    body = <Text tone="muted">Nenhum pedido esperando resposta.</Text>;
  } else {
    body = requests.data.map((request) => {
      const name = personName(request);
      const reply = (accept: boolean) => {
        answer.reset();
        guard((done) => answer.mutate({ communityId, userId: request.id, accept }, { onSettled: done }));
      };
      return (
        <PersonRow key={request.id} person={request}>
          <View style={styles.actions}>
            <Button
              label="Aceitar"
              accessibilityLabel={`Aceitar pedido de ${name}`}
              disabled={answer.isPending}
              onPress={() => reply(true)}
            />
            <Button
              label="Recusar"
              accessibilityLabel={`Recusar pedido de ${name}`}
              variant="ghost"
              disabled={answer.isPending}
              onPress={() => reply(false)}
            />
          </View>
        </PersonRow>
      );
    });
  }

  return (
    <Section title="Pedidos de entrada">
      {body}
      <ErrorText>{answer.isError ? adminErrorMessage(answer.error, "request") : null}</ErrorText>
    </Section>
  );
}

const styles = StyleSheet.create({
  center: { padding: tokens.space.lg, alignItems: "center" },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
});
