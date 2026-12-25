import { ActivityIndicator, StyleSheet, View } from "react-native";

import { useRevokeInvitation, useSentInvitations } from "@/api/communities";
import { listErrorMessage } from "@/features/rede/PostList";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { adminErrorMessage } from "../errors";
import { useGuard } from "./useGuard";

const NO_NAME = "Pessoa sem nome de usuário";

/** Convites sem resposta. A API diz quais eu posso revogar (`can_revoke`); os outros são só leitura. */
export function SentInvitations({ communityId }: { communityId: string }) {
  const { colors } = useTheme();
  const query = useSentInvitations(communityId);
  const revoke = useRevokeInvitation();
  const guard = useGuard();
  const invitations = query.data?.pages.flatMap((page) => page.items) ?? [];

  let body;
  if (query.isPending) {
    body = (
      <View style={styles.center}>
        <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel="Carregando convites enviados" color={colors.ink} />
      </View>
    );
  } else if (invitations.length === 0) {
    body = query.isError ? null : <Text tone="muted">Nenhum convite sem resposta.</Text>;
  } else {
    body = invitations.map((invitation) => {
      const name = invitation.username ? `@${invitation.username}` : NO_NAME;
      return (
        <Card key={invitation.id} style={styles.card}>
          <Text variant="label" numberOfLines={1}>
            {name}
          </Text>
          {invitation.inviter_username ? (
            <Text variant="caption" numberOfLines={1}>{`Convite de @${invitation.inviter_username}`}</Text>
          ) : null}
          {invitation.can_revoke ? (
            <Button
              label="Revogar"
              accessibilityLabel={`Revogar convite de ${invitation.username ? name : NO_NAME.toLowerCase()}`}
              variant="ghost"
              disabled={revoke.isPending}
              onPress={() => {
                revoke.reset();
                guard((done) => revoke.mutate({ communityId, invitationId: invitation.id }, { onSettled: done }));
              }}
            />
          ) : null}
        </Card>
      );
    });
  }

  return (
    <View style={styles.box}>
      <Text variant="label">Convites sem resposta</Text>
      {body}
      {query.isError ? (
        <ErrorState
          message={listErrorMessage(query.error)}
          onRetry={() => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())}
        />
      ) : query.hasNextPage ? (
        <Button
          label={query.isFetchingNextPage ? "Carregando…" : "Carregar mais convites"}
          variant="ghost"
          disabled={query.isFetchingNextPage}
          onPress={() => void query.fetchNextPage()}
        />
      ) : null}
      <ErrorText>{revoke.isError ? adminErrorMessage(revoke.error, "revoke") : null}</ErrorText>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: tokens.space.sm },
  card: { gap: tokens.space.sm, padding: tokens.space.md },
  center: { padding: tokens.space.lg, alignItems: "center" },
});
