import { useRouter } from "expo-router";
import { ShieldCheck } from "lucide-react-native";
import { useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { socialErrorMessage, useBlocks, useUnblock } from "@/api/social";
import { PersonRow, personName } from "@/features/rede/PersonRow";
import { Button } from "@/ui/Button";
import { EmptyState } from "@/ui/EmptyState";
import { ErrorState } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

export default function BloqueadosScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const blocks = useBlocks();
  const unblock = useUnblock();
  const [failedId, setFailedId] = useState<string | null>(null);

  let body;
  if (blocks.isError && !blocks.data) {
    body = <ErrorState message="Não foi possível carregar os bloqueios." onRetry={() => blocks.refetch()} />;
  } else if (!blocks.data) {
    body = (
      <View style={styles.center}>
        <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel="Carregando bloqueios" color={colors.ink} />
      </View>
    );
  } else if (blocks.data.length === 0) {
    body = (
      <EmptyState
        icon={ShieldCheck}
        title="Ninguém bloqueado"
        message="Quem você bloquear aparece aqui, e você pode desbloquear quando quiser."
      />
    );
  } else {
    body = blocks.data.map((person) => (
      <PersonRow
        key={person.id}
        person={person}
        error={unblock.isError && failedId === person.id ? socialErrorMessage(unblock.error) : null}
      >
        <Button
          label="Desbloquear"
          accessibilityLabel={`Desbloquear ${personName(person)}`}
          variant="ghost"
          disabled={unblock.isPending && unblock.variables === person.id}
          onPress={() => {
            setFailedId(null);
            unblock.mutate(person.id, { onError: () => setFailedId(person.id) });
          }}
        />
      </PersonRow>
    ));
  }

  return (
    <Screen scroll>
      <Button label="Voltar" variant="ghost" onPress={() => router.back()} />
      <Text variant="title" accessibilityRole="header">
        Bloqueados
      </Text>
      {body}
    </Screen>
  );
}

const styles = StyleSheet.create({ center: { padding: tokens.space.xl, alignItems: "center" } });
