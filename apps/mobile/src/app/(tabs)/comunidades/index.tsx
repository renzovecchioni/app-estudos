import { useRouter } from "expo-router";
import { MailOpen, Users } from "lucide-react-native";
import { useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, View } from "react-native";

import { useCommunities, useInvitations } from "@/api/communities";
import { useMe } from "@/api/productivity";
import type { CommunityOut } from "@/api/types";
import { CommunityCard } from "@/features/comunidades/CommunityCard";
import { communityHref, discoverHref, invitationsHref, newCommunityHref } from "@/features/comunidades/routes";
import { listErrorMessage } from "@/features/rede/PostList";
import { plural } from "@/lib/format";
import { canDiscover } from "@/lib/participation";
import { useRefetchOnFocus } from "@/lib/useRefetchOnFocus";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { EmptyState } from "@/ui/EmptyState";
import { ErrorState } from "@/ui/ErrorState";
import { FAB } from "@/ui/FAB";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

/** Cobre o botão flutuante (56 + 24 de margem) mais uma folga, para ele não tapar o último cartão. */
const FAB_CLEARANCE = 104;

export default function ComunidadesScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const mine = useCommunities("mine");
  const me = useMe();
  const invitations = useInvitations();
  useRefetchOnFocus(mine.refetch);
  useRefetchOnFocus(invitations.refetch);
  // Só o gesto mostra o indicador: a releitura ao voltar o foco é silenciosa.
  const [pulling, setPulling] = useState(false);

  // `mine` não pagina: uma página traz as minhas e os meus pedidos de entrada.
  const communities = useMemo<CommunityOut[]>(
    () => mine.data?.pages.flatMap((page) => [...page.items, ...page.pending]) ?? [],
    [mine.data],
  );
  const discover = !!me.data && canDiscover(me.data);
  const invited = invitations.data?.length ?? 0;
  const isEmpty = mine.isSuccess && communities.length === 0;

  const header = (
    <>
      <Text variant="title" accessibilityRole="header">
        Comunidades
      </Text>
      {invited > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Você tem ${plural(invited, "convite", "convites")}`}
          onPress={() => router.push(invitationsHref())}
        >
          <Card color={colors.pastel.yellow} style={styles.invites}>
            <MailOpen size={24} color={colors.onPastel} />
            <Text tone="onPastel" style={styles.invitesText}>
              {`Você tem ${plural(invited, "convite", "convites")}`}
            </Text>
          </Card>
        </Pressable>
      ) : null}
      {discover && !isEmpty ? (
        <Button label="Descobrir comunidades" variant="ghost" onPress={() => router.push(discoverHref())} />
      ) : null}
    </>
  );

  let placeholder = null;
  if (mine.isPending) {
    placeholder = (
      <View style={styles.center}>
        <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel="Carregando comunidades" color={colors.ink} />
      </View>
    );
  } else if (mine.isError) {
    placeholder = <ErrorState message={listErrorMessage(mine.error)} onRetry={() => mine.refetch()} />;
  } else {
    placeholder = (
      <View style={styles.empty}>
        <EmptyState
          icon={Users}
          title="Você ainda não está em nenhuma comunidade"
          message={
            discover
              ? "Crie uma comunidade ou um grupo de estudos, ou descubra comunidades públicas para entrar."
              : "Crie um grupo de estudos ou aceite um convite para participar de um."
          }
        />
        <Button label="Criar uma comunidade" onPress={() => router.push(newCommunityHref())} />
        {discover ? (
          <Button label="Descobrir comunidades" variant="ghost" onPress={() => router.push(discoverHref())} />
        ) : null}
      </View>
    );
  }

  return (
    <Screen>
      <FlatList
        testID="comunidades-lista"
        style={styles.list}
        contentContainerStyle={[styles.content, { paddingBottom: FAB_CLEARANCE }]}
        data={communities}
        keyExtractor={(community) => community.id}
        ListHeaderComponent={<View style={styles.header}>{header}</View>}
        ListEmptyComponent={<View>{placeholder}</View>}
        renderItem={({ item }) => (
          <CommunityCard community={item} onOpen={() => router.push(communityHref(item.id))} />
        )}
        ItemSeparatorComponent={Gap}
        refreshControl={
          <RefreshControl
            refreshing={pulling}
            onRefresh={async () => {
              setPulling(true);
              await Promise.all([mine.refetch(), invitations.refetch()]);
              setPulling(false);
            }}
            tintColor={colors.ink}
          />
        }
      />
      <FAB label="Criar" onPress={() => router.push(newCommunityHref())} />
    </Screen>
  );
}

const Gap = () => <View style={styles.gap} />;

const styles = StyleSheet.create({
  list: { flex: 1 },
  content: { flexGrow: 1 },
  header: { gap: tokens.space.md, marginBottom: tokens.space.md },
  gap: { height: tokens.space.md },
  center: { padding: tokens.space.xl, alignItems: "center" },
  empty: { gap: tokens.space.md },
  invites: { flexDirection: "row", alignItems: "center", gap: tokens.space.md },
  invitesText: { flex: 1 },
});
