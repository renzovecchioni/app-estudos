import { useRouter } from "expo-router";
import { UserCheck } from "lucide-react-native";
import { useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { socialErrorMessage, useFollowRequests, useRespondFollowRequest } from "@/api/social";
import { PersonRow, personName } from "@/features/rede/PersonRow";
import { Button } from "@/ui/Button";
import { EmptyState } from "@/ui/EmptyState";
import { ErrorState } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

export default function PedidosScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const requests = useFollowRequests();
  const respond = useRespondFollowRequest();
  // O erro vale para a pessoa em que se tocou; ao tocar em outra, o anterior some.
  const [failedId, setFailedId] = useState<string | null>(null);

  function answer(userId: string, accept: boolean) {
    setFailedId(null);
    respond.mutate({ userId, accept }, { onError: () => setFailedId(userId) });
  }

  // Aberta pelo atalho da aba Você, pode não haver tela anterior nesta pilha: vai para a Rede.
  const goBack = () => (router.canGoBack() ? router.back() : router.replace("/rede"));

  let body;
  if (requests.isError && !requests.data) {
    body = <ErrorState message="Não foi possível carregar os pedidos." onRetry={() => requests.refetch()} />;
  } else if (!requests.data) {
    body = (
      <View style={styles.center}>
        <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel="Carregando pedidos" color={colors.ink} />
      </View>
    );
  } else if (requests.data.length === 0) {
    body = <EmptyState icon={UserCheck} title="Nenhum pedido" message="Quando alguém pedir para seguir você, aparece aqui." />;
  } else {
    body = requests.data.map((person) => {
      const name = personName(person);
      const busy = respond.isPending && respond.variables?.userId === person.id;
      return (
        <PersonRow
          key={person.id}
          person={person}
          error={respond.isError && failedId === person.id ? socialErrorMessage(respond.error) : null}
        >
          <Button label="Aceitar" accessibilityLabel={`Aceitar ${name}`} disabled={busy} onPress={() => answer(person.id, true)} />
          <Button
            label="Recusar"
            accessibilityLabel={`Recusar ${name}`}
            variant="ghost"
            disabled={busy}
            onPress={() => answer(person.id, false)}
          />
        </PersonRow>
      );
    });
  }

  return (
    <Screen scroll>
      <Button label="Voltar" variant="ghost" onPress={goBack} />
      <Text variant="title" accessibilityRole="header">
        Pedidos para seguir
      </Text>
      {body}
    </Screen>
  );
}

const styles = StyleSheet.create({ center: { padding: tokens.space.xl, alignItems: "center" } });
