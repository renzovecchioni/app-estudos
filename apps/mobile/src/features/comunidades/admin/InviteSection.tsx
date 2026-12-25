import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { useInvite } from "@/api/communities";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { adminErrorMessage } from "../errors";
import { Section } from "./Section";
import { SentInvitations } from "./SentInvitations";
import { useGuard } from "./useGuard";

/**
 * Convite por `username` exato e, embaixo, os convites ainda sem resposta. Toda recusa do servidor (inexistente, bloqueado, já membro...) mostra o mesmo texto.
 */
export function InviteSection({ communityId }: { communityId: string }) {
  const [username, setUsername] = useState("");
  const [sent, setSent] = useState<string | null>(null);
  const invite = useInvite();
  const guard = useGuard();
  const clean = username.trim().replace(/^@+/, "").trim();

  const edit = (value: string) => {
    setUsername(value);
    setSent(null);
    invite.reset();
  };
  const submit = () => {
    if (!clean) return;
    guard((done) =>
      invite.mutate(
        { communityId, username: clean },
        {
          onSuccess: () => {
            setSent(clean);
            setUsername("");
          },
          onSettled: done,
        },
      ),
    );
  };

  return (
    <Section title="Convidar">
      <View style={styles.box}>
        <Field label="Nome de usuário" value={username} onChangeText={edit} autoCapitalize="none" />
        <Button label="Convidar" disabled={!clean || invite.isPending} onPress={submit} />
        {sent ? <Text accessibilityRole="text">{`Convite enviado para @${sent}.`}</Text> : null}
        <ErrorText>{invite.isError ? adminErrorMessage(invite.error, "invite") : null}</ErrorText>
      </View>
      <SentInvitations communityId={communityId} />
    </Section>
  );
}

const styles = StyleSheet.create({ box: { gap: tokens.space.sm } });
