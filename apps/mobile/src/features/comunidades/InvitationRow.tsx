import { StyleSheet, View } from "react-native";

import type { InvitationOut } from "@/api/types";
import { relativeTime } from "@/lib/date";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

type Props = {
  invitation: InvitationOut;
  onAccept: () => void;
  onDecline: () => void;
  /** Resposta em andamento: trava os dois botões. */
  busy?: boolean;
  error?: string | null;
};

/** Convite recebido. O convidado ainda não vê a comunidade: só o nome dela e quem convidou. */
export function InvitationRow({ invitation, onAccept, onDecline, busy, error = null }: Props) {
  const name = invitation.community_name;
  return (
    <Card style={styles.card}>
      <View>
        <Text variant="heading">{name}</Text>
        {invitation.inviter_username ? (
          <Text variant="caption">{`Convite de @${invitation.inviter_username}`}</Text>
        ) : null}
        <Text variant="caption">{relativeTime(invitation.created_at)}</Text>
      </View>
      <View style={styles.actions}>
        <Button
          label="Aceitar"
          accessibilityLabel={`Aceitar convite para ${name}`}
          disabled={busy}
          onPress={onAccept}
        />
        <Button
          label="Recusar"
          variant="ghost"
          accessibilityLabel={`Recusar convite para ${name}`}
          disabled={busy}
          onPress={onDecline}
        />
      </View>
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: tokens.space.md },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
});
