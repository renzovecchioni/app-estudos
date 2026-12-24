import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import type { PersonOut } from "@/api/types";
import { Card } from "@/ui/Card";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

/** Nome que aparece nas listas de pessoas: o de exibição, senão o @usuário. */
export const personName = (p: PersonOut): string =>
  p.display_name ?? (p.username ? `@${p.username}` : "Usuário");

/** Cartão de uma pessoa (pedidos, bloqueados): nome, @usuário e as ações que a tela passa. */
export function PersonRow({ person, error = null, children }: { person: PersonOut; error?: string | null; children: ReactNode }) {
  return (
    <Card style={styles.card}>
      <View>
        <Text variant="heading">{personName(person)}</Text>
        {person.display_name && person.username ? <Text variant="caption">{`@${person.username}`}</Text> : null}
      </View>
      <View style={styles.actions}>{children}</View>
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: tokens.space.md },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
});
