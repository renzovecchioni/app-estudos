import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { useJoin, useLeave } from "@/api/communities";
import { socialErrorMessage } from "@/api/social";
import type { CommunityOut, Me } from "@/api/types";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { entryAction } from "./permissions";

type Props = { community: CommunityOut; me: Me | undefined };

/**
 * O botão de estado da comunidade: Entrar, Pedir para entrar, Pedido enviado (com cancelar) ou Sair
 * (dois toques). Nada além do que a API aceitaria; o erro dela aparece como texto.
 */
export function EntryPanel({ community, me }: Props) {
  const join = useJoin();
  const leave = useLeave();
  const [confirming, setConfirming] = useState(false);
  const action = entryAction(community, me);
  const busy = join.isPending || leave.isPending;
  const error = join.isError ? join.error : leave.isError ? leave.error : null;

  const leaveNow = () => {
    join.reset();
    leave.mutate(community.id, { onSuccess: () => setConfirming(false) });
  };
  const joinNow = () => {
    leave.reset();
    join.mutate(community.id);
  };

  let body = null;
  if (action === "join") {
    body = <Button label="Entrar" disabled={busy} onPress={joinNow} />;
  } else if (action === "request") {
    body = <Button label="Pedir para entrar" disabled={busy} onPress={joinNow} />;
  } else if (action === "pending") {
    body = (
      <>
        <Text variant="label" accessibilityRole="text">
          Pedido enviado
        </Text>
        <Text variant="caption">Um moderador ou administrador vai responder ao seu pedido.</Text>
        <Button label="Cancelar pedido" variant="ghost" disabled={busy} onPress={leaveNow} />
      </>
    );
  } else if (action === "leave" && !confirming) {
    body = <Button label="Sair" variant="ghost" disabled={busy} onPress={() => setConfirming(true)} />;
  } else if (action === "leave") {
    body = (
      <>
        <Text variant="heading" accessibilityRole="header" numberOfLines={2}>
          {`Sair de ${community.name}?`}
        </Text>
        <Text>
          {community.visibility === "private"
            ? "Você só volta com um novo convite."
            : "Você deixa de participar e perde os canais privados em que está."}
        </Text>
        <Button label="Confirmar saída" disabled={busy} onPress={leaveNow} />
        <Button label="Cancelar" variant="ghost" disabled={busy} onPress={() => setConfirming(false)} />
      </>
    );
  }

  if (!body && !error) return null;
  return (
    <View style={styles.box}>
      {body}
      <ErrorText>{error ? socialErrorMessage(error) : null}</ErrorText>
    </View>
  );
}

const styles = StyleSheet.create({ box: { gap: tokens.space.sm } });
