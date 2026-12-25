import { useRouter } from "expo-router";
import { MailOpen } from "lucide-react-native";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { useInvitations, useRespondInvitation } from "@/api/communities";
import { socialErrorMessage } from "@/api/social";
import { InvitationRow } from "@/features/comunidades/InvitationRow";
import { communitiesHref } from "@/features/comunidades/routes";
import { useRefetchOnFocus } from "@/lib/useRefetchOnFocus";
import { Button } from "@/ui/Button";
import { EmptyState } from "@/ui/EmptyState";
import { ErrorState } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

export default function ConvitesScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const invitations = useInvitations();
  useRefetchOnFocus(invitations.refetch);
  const respond = useRespondInvitation();
  const goBack = () => (router.canGoBack() ? router.back() : router.replace(communitiesHref()));
  // Uma resposta por vez (todos os botões travam): o erro é sempre o do último convite tocado.
  const failed = respond.isError ? respond.variables?.invitationId : undefined;

  return (
    <Screen scroll onRefresh={() => invitations.refetch()}>
      <Button label="Voltar" variant="ghost" onPress={goBack} />
      <Text variant="title" accessibilityRole="header">
        Convites
      </Text>
      {invitations.isPending ? (
        <View style={styles.center}>
          <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel="Carregando convites" color={colors.ink} />
        </View>
      ) : invitations.isError ? (
        <ErrorState message="Não foi possível carregar. Tente de novo." onRetry={() => invitations.refetch()} />
      ) : invitations.data.length === 0 ? (
        <EmptyState
          icon={MailOpen}
          title="Nenhum convite no momento"
          message="Quando alguém convidar você para uma comunidade, o convite aparece aqui."
        />
      ) : (
        invitations.data.map((invitation) => (
          <InvitationRow
            key={invitation.id}
            invitation={invitation}
            busy={respond.isPending}
            error={failed === invitation.id ? socialErrorMessage(respond.error) : null}
            onAccept={() =>
              respond.mutate({ invitationId: invitation.id, communityId: invitation.community_id, accept: true })
            }
            onDecline={() =>
              respond.mutate({ invitationId: invitation.id, communityId: invitation.community_id, accept: false })
            }
          />
        ))
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({ center: { padding: tokens.space.xl, alignItems: "center" } });
