import { useLocalSearchParams, useRouter } from "expo-router";
import { useMemo } from "react";
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, View } from "react-native";

import { ApiError } from "@/api/client";
import { useCommunity, useMembers } from "@/api/communities";
import { useMe } from "@/api/productivity";
import type { MemberOut } from "@/api/types";
import { CommunityNotFound } from "@/features/comunidades/CommunityNotFound";
import { MemberMenu } from "@/features/comunidades/MemberMenu";
import { MemberRow } from "@/features/comunidades/MemberRow";
import { canInviteMembers } from "@/features/comunidades/permissions";
import { adminHref } from "@/features/comunidades/routes";
import { listErrorMessage } from "@/features/rede/PostList";
import { Button } from "@/ui/Button";
import { ErrorState } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

export default function MembrosScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const communityId = id ?? "";
  const community = useCommunity(communityId);
  const members = useMembers(communityId);
  const me = useMe();
  const goBack = () => (router.canGoBack() ? router.back() : router.replace("/comunidades"));

  // Sem repetidos: a página nova pode trazer quem já veio se alguém entrou entre uma leitura e outra.
  const rows = useMemo(() => {
    const seen = new Set<string>();
    const out: MemberOut[] = [];
    for (const page of members.data?.pages ?? []) {
      for (const member of page.items) {
        if (!seen.has(member.id)) {
          seen.add(member.id);
          out.push(member);
        }
      }
    }
    return out;
  }, [members.data]);

  // O 404 vence o dado em cache; o da lista de membros vale o mesmo (a comunidade some para quem perdeu acesso).
  const notFound = [community.error, members.error].some((e) => e instanceof ApiError && e.status === 404);
  if (notFound) {
    return (
      <Screen scroll>
        <Button label="Voltar" variant="ghost" onPress={goBack} />
        <CommunityNotFound />
      </Screen>
    );
  }

  const data = community.data;
  const role = data?.my_role ?? null;
  const failedWithRows = members.isError && !members.isFetching && rows.length > 0;

  let placeholder = null;
  if (members.isPending) {
    placeholder = (
      <View style={styles.center}>
        <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel="Carregando membros" color={colors.ink} />
      </View>
    );
  } else if (members.isError) {
    placeholder = <ErrorState message={listErrorMessage(members.error)} onRetry={() => members.refetch()} />;
  } else {
    placeholder = <Text tone="muted">Nenhum membro para mostrar.</Text>;
  }

  return (
    <Screen>
      <FlatList
        testID="membros-lista"
        style={styles.list}
        contentContainerStyle={styles.content}
        data={rows}
        keyExtractor={(member) => member.id}
        ListHeaderComponent={
          <View style={styles.header}>
            <Button label="Voltar" variant="ghost" onPress={goBack} />
            <Text variant="title" accessibilityRole="header">
              Membros
            </Text>
            {data ? <Text tone="muted" numberOfLines={2}>{data.name}</Text> : null}
            {data && canInviteMembers(role, data.visibility, me.data) ? (
              <Button label="Convidar" onPress={() => router.push(adminHref(data.id))} />
            ) : null}
          </View>
        }
        ListEmptyComponent={<View>{placeholder}</View>}
        renderItem={({ item }) => (
          <MemberRow member={item}>
            {me.data ? (
              <MemberMenu communityId={communityId} member={item} actorRole={role} isSelf={item.id === me.data.id} />
            ) : null}
          </MemberRow>
        )}
        ItemSeparatorComponent={Gap}
        ListFooterComponent={
          failedWithRows ? (
            <View style={styles.more}>
              <ErrorState
                message={listErrorMessage(members.error)}
                onRetry={() => (members.isFetchNextPageError ? members.fetchNextPage() : members.refetch())}
              />
            </View>
          ) : members.hasNextPage ? (
            <View style={styles.more}>
              <Button
                label={members.isFetchingNextPage ? "Carregando…" : "Carregar mais"}
                variant="ghost"
                disabled={members.isFetchingNextPage}
                onPress={() => members.fetchNextPage()}
              />
            </View>
          ) : undefined
        }
        refreshControl={
          <RefreshControl
            refreshing={members.isRefetching && !members.isFetchingNextPage}
            onRefresh={async () => {
              await Promise.all([members.refetch(), community.refetch()]);
            }}
            tintColor={colors.ink}
          />
        }
      />
    </Screen>
  );
}

const Gap = () => <View style={styles.gap} />;

const styles = StyleSheet.create({
  list: { flex: 1 },
  content: { flexGrow: 1, paddingBottom: tokens.space.xl },
  header: { gap: tokens.space.md, marginBottom: tokens.space.md },
  gap: { height: tokens.space.md },
  center: { padding: tokens.space.xl, alignItems: "center" },
  more: { marginTop: tokens.space.md },
});
