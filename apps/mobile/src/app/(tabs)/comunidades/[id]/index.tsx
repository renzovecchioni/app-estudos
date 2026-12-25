import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";

import { ApiError } from "@/api/client";
import { communityKeys, useChannels, useCommunity } from "@/api/communities";
import { useMe } from "@/api/productivity";
import { socialErrorMessage } from "@/api/social";
import type { CommunityDetail } from "@/api/types";
import { ChannelRow } from "@/features/comunidades/ChannelRow";
import { CommunityNotFound } from "@/features/comunidades/CommunityNotFound";
import { EntryPanel } from "@/features/comunidades/EntryPanel";
import { CATEGORY_LABEL, JOIN_POLICY_LABEL, ROLE_LABEL, VISIBILITY_LABEL } from "@/features/comunidades/labels";
import { canConfigure } from "@/features/comunidades/permissions";
import { adminHref, channelHref, membersHref } from "@/features/comunidades/routes";
import { listErrorMessage } from "@/features/rede/PostList";
import { plural } from "@/lib/format";
import { useRefetchOnFocus } from "@/lib/useRefetchOnFocus";
import { Avatar } from "@/ui/Avatar";
import { Badge } from "@/ui/Badge";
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

function Channels({ community }: { community: CommunityDetail }) {
  const router = useRouter();
  const { colors } = useTheme();
  const channels = useChannels(community.id);
  useRefetchOnFocus(channels.refetch);
  const isMember = community.my_status === "active";

  let body;
  if (channels.isPending) {
    body = (
      <View style={styles.center}>
        <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel="Carregando canais" color={colors.ink} />
      </View>
    );
  } else if (channels.isError) {
    body = <ErrorState message={listErrorMessage(channels.error)} onRetry={() => channels.refetch()} />;
  } else if (channels.data.length === 0) {
    body = <Text tone="muted">Esta comunidade ainda não tem canais que você possa ver.</Text>;
  } else {
    body = channels.data.map((channel) => (
      <ChannelRow key={channel.id} channel={channel} onOpen={() => router.push(channelHref(community.id, channel.id))} />
    ));
  }

  return (
    <View style={styles.section}>
      <Text variant="heading" accessibilityRole="header">
        Canais
      </Text>
      {!isMember ? (
        <Text tone="muted">
          {community.my_status === "pending" ? "Você pode ler os canais públicos enquanto espera a resposta." : "Entre para participar"}
        </Text>
      ) : null}
      {body}
    </View>
  );
}

export default function ComunidadeScreen() {
  const router = useRouter();
  const client = useQueryClient();
  const { colors } = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const communityId = id ?? "";
  const community = useCommunity(communityId);
  useRefetchOnFocus(community.refetch);
  const me = useMe();
  // Aberta sem tela anterior (link direto) não há para onde voltar: vai para a lista.
  const goBack = () => (router.canGoBack() ? router.back() : router.replace("/comunidades"));
  // O 404 vem ANTES do dado: quem perdeu o acesso não continua vendo a comunidade guardada.
  const notFound = community.error instanceof ApiError && community.error.status === 404;

  // O detalhe já é limpo pelo `readItem`; o que a tela lia junto sai também.
  useEffect(() => {
    if (!notFound) return;
    client.removeQueries({ queryKey: communityKeys.channels(communityId) });
    client.removeQueries({ queryKey: communityKeys.members(communityId) });
  }, [notFound, client, communityId]);

  let body;
  if (notFound) {
    body = <CommunityNotFound />;
  } else if (community.data) {
    const data = community.data;
    body = (
      <>
        <View style={styles.head}>
          <Avatar name={data.name} size={64} fileId={data.image_file_id} />
          <View style={styles.headText}>
            <Text variant="title" accessibilityRole="header">
              {data.name}
            </Text>
            <View style={styles.badges}>
              <Badge label={CATEGORY_LABEL[data.category]} />
              <Badge label={VISIBILITY_LABEL[data.visibility]} tone={data.visibility === "public" ? "info" : "neutral"} />
              {data.my_role ? <Badge label={ROLE_LABEL[data.my_role]} tone="success" /> : null}
            </View>
          </View>
        </View>
        {data.description ? <Text>{data.description}</Text> : null}
        <Text variant="caption">
          {data.visibility === "public" ? JOIN_POLICY_LABEL[data.join_policy] : "Só por convite"}
        </Text>
        <Text>{plural(data.member_count, "membro", "membros")}</Text>
        <Button label="Ver membros" variant="ghost" onPress={() => router.push(membersHref(data.id))} />
        <EntryPanel community={data} me={me.data} />
        {canConfigure(data.my_role) ? (
          <Button label="Configurar" variant="ghost" onPress={() => router.push(adminHref(data.id))} />
        ) : null}
        <Channels community={data} />
      </>
    );
  } else if (community.isError) {
    body = <ErrorState message={loadMessage(community.error)} onRetry={() => community.refetch()} />;
  } else {
    body = (
      <View style={styles.center}>
        <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel="Carregando comunidade" color={colors.ink} />
      </View>
    );
  }

  return (
    <Screen
      scroll
      testID="comunidade"
      onRefresh={() =>
        Promise.all([
          community.refetch(),
          client.refetchQueries({ queryKey: communityKeys.channels(communityId) }),
        ])
      }
    >
      <Button label="Voltar" variant="ghost" onPress={goBack} />
      {body}
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { padding: tokens.space.xl, alignItems: "center" },
  head: { flexDirection: "row", alignItems: "center", gap: tokens.space.md },
  headText: { flex: 1, gap: tokens.space.sm },
  badges: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
  section: { gap: tokens.space.sm },
});
