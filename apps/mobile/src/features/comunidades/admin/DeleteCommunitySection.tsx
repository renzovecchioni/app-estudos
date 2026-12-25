import { useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { useDeleteCommunity } from "@/api/communities";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { adminErrorMessage } from "../errors";
import { communitiesHref } from "../routes";
import { Section } from "./Section";
import { useGuard } from "./useGuard";

type Props = { communityId: string; communityName: string };

/**
 * Apagar a comunidade para todos. Dois toques e, no segundo passo, o nome digitado igual: o botão
 * final só habilita quando o texto confere (sem contar espaços nas pontas).
 */
export function DeleteCommunitySection({ communityId, communityName }: Props) {
  const router = useRouter();
  const remove = useDeleteCommunity();
  const guard = useGuard();
  const [asking, setAsking] = useState(false);
  const [typed, setTyped] = useState("");
  const matches = typed.trim() === communityName;

  const close = () => {
    setAsking(false);
    setTyped("");
    remove.reset();
  };

  return (
    <Section title="Apagar comunidade">
      {!asking ? (
        <Button label="Apagar comunidade" variant="ghost" onPress={() => setAsking(true)} />
      ) : (
        <View style={styles.box}>
          <Text>A comunidade some para todos, com os canais e as mensagens. Isso não pode ser desfeito.</Text>
          <Text variant="label">{`Digite ${communityName} para confirmar.`}</Text>
          <Field label="Nome da comunidade" value={typed} onChangeText={setTyped} autoCapitalize="none" />
          <Button
            label="Apagar para sempre"
            disabled={!matches || remove.isPending}
            onPress={() => {
              if (!matches) return;
              guard((done) =>
                remove.mutate(communityId, { onSuccess: () => router.dismissTo(communitiesHref()), onSettled: done }),
              );
            }}
          />
          <Button label="Cancelar exclusão" variant="ghost" disabled={remove.isPending} onPress={close} />
          <ErrorText>{remove.isError ? adminErrorMessage(remove.error) : null}</ErrorText>
        </View>
      )}
    </Section>
  );
}

const styles = StyleSheet.create({ box: { gap: tokens.space.sm } });
