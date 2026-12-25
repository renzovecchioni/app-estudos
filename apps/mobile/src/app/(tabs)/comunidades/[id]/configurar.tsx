import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";

import { ApiError } from "@/api/client";
import { communityKeys, useCommunity } from "@/api/communities";
import { useMe } from "@/api/productivity";
import { socialErrorMessage } from "@/api/social";
import { BansSection } from "@/features/comunidades/admin/BansSection";
import { ChannelsSection } from "@/features/comunidades/admin/ChannelsSection";
import { DataSection } from "@/features/comunidades/admin/DataSection";
import { DeleteCommunitySection } from "@/features/comunidades/admin/DeleteCommunitySection";
import { InviteSection } from "@/features/comunidades/admin/InviteSection";
import { LeaveSection } from "@/features/comunidades/admin/LeaveSection";
import { RequestsSection } from "@/features/comunidades/admin/RequestsSection";
import { CommunityNotFound } from "@/features/comunidades/CommunityNotFound";
import {
  canConfigure,
  canDeleteChannel,
  canDeleteCommunity,
  canEditCommunity,
  canInviteMembers,
  canUnban,
} from "@/features/comunidades/permissions";
import { communitiesHref } from "@/features/comunidades/routes";
import { Button } from "@/ui/Button";
import { ErrorState } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

/** O texto cru do servidor vem sem acento: só 403 e 429 mostram a mensagem dele. */
function loadMessage(error: unknown): string {
  if (error instanceof ApiError && (error.status === 403 || error.status === 429)) {
    return socialErrorMessage(error);
  }
  return "Não foi possível carregar a comunidade.";
}

/**
 * Administração da comunidade, só para moderador e administrador. Quem não alcança (member, pedido
 * pendente, visitante, banido, id desconhecido) vê o MESMO estado de "não encontrada" da comunidade,
 * e o 404 vence o dado em cache. Cada seção só aparece para o papel que a API aceitaria.
 */
export default function ConfigurarScreen() {
  const router = useRouter();
  const client = useQueryClient();
  const { colors } = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const communityId = id ?? "";
  const community = useCommunity(communityId);
  const me = useMe();
  const goBack = () => (router.canGoBack() ? router.back() : router.replace(communitiesHref()));

  const data = community.data;
  const notFound =
    (community.error instanceof ApiError && community.error.status === 404) ||
    (data !== undefined && !canConfigure(data.my_role));

  // O detalhe já é limpo pelo `readItem`; o que a tela lia junto sai também.
  useEffect(() => {
    if (!notFound) return;
    for (const key of [
      communityKeys.channels,
      communityKeys.members,
      communityKeys.requests,
      communityKeys.bans,
      communityKeys.sentInvitations,
    ]) {
      client.removeQueries({ queryKey: key(communityId) });
    }
  }, [notFound, client, communityId]);

  let body;
  if (notFound) {
    body = <CommunityNotFound />;
  } else if (data && me.data) {
    const role = data.my_role;
    const self = me.data;
    body = (
      <>
        <Text variant="title" accessibilityRole="header">
          Configurar comunidade
        </Text>
        <Text tone="muted" numberOfLines={2}>
          {data.name}
        </Text>
        {canEditCommunity(role) ? <DataSection community={data} me={self} /> : null}
        {data.visibility === "public" ? <RequestsSection communityId={data.id} /> : null}
        {canInviteMembers(role, data.visibility, self) ? <InviteSection communityId={data.id} /> : null}
        <ChannelsSection communityId={data.id} selfId={self.id} canDelete={canDeleteChannel(role)} />
        <BansSection communityId={data.id} canUnban={canUnban(role)} />
        <LeaveSection communityId={data.id} communityName={data.name} isAdmin={role === "admin"} selfId={self.id} />
        {canDeleteCommunity(role) ? <DeleteCommunitySection communityId={data.id} communityName={data.name} /> : null}
      </>
    );
  } else if (community.isError) {
    body = <ErrorState message={loadMessage(community.error)} onRetry={() => community.refetch()} />;
  } else if (me.isError) {
    body = <ErrorState message="Não foi possível carregar o seu perfil." onRetry={() => me.refetch()} />;
  } else {
    body = (
      <View style={styles.center}>
        <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel="Carregando comunidade" color={colors.ink} />
      </View>
    );
  }

  return (
    <Screen scroll>
      <Button label="Voltar" variant="ghost" onPress={goBack} />
      {body}
    </Screen>
  );
}

const styles = StyleSheet.create({ center: { padding: tokens.space.xl, alignItems: "center" } });
