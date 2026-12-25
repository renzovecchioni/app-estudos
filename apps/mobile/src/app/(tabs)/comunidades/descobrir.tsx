import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { ActivityIndicator, FlatList, StyleSheet, View } from "react-native";

import { useCommunities } from "@/api/communities";
import { ApiError } from "@/api/client";
import { useMe } from "@/api/productivity";
import type { CommunityOut } from "@/api/types";
import { CommunityCard } from "@/features/comunidades/CommunityCard";
import { DiscoverRestricted } from "@/features/comunidades/DiscoverRestricted";
import { communityHref } from "@/features/comunidades/routes";
import { listErrorMessage } from "@/features/rede/PostList";
import { canDiscover } from "@/lib/participation";
import { useDebouncedValue } from "@/lib/useDebouncedValue";
import { Button } from "@/ui/Button";
import { ErrorState } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

const DEBOUNCE_MS = 400;
const MIN_CHARS = 2; // a mesma regra da busca da Rede
const MAX_CHARS = 80; // acima disso a API responde 422

/** Texto cru do servidor vem sem acento: só o 429 tem mensagem própria. */
const errorMessage = (error: unknown) =>
  error instanceof ApiError && error.network
    ? "Sem conexão com a internet. Verifique e tente de novo."
    : listErrorMessage(error);

export default function DescobrirScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const me = useMe();
  const [text, setText] = useState("");

  const typed = text.trim();
  const term = useDebouncedValue(typed, DEBOUNCE_MS);
  const allowed = !!me.data && canDiscover(me.data);
  // Sem permissão ou com termo curto não há requisição; o debounce ainda pode estar no termo antigo.
  const enabled = allowed && typed.length >= MIN_CHARS && term.length >= MIN_CHARS;
  const query = useCommunities("discover", term, { enabled });
  // Digitando: a consulta ativa ainda é a do termo anterior.
  const waiting = allowed && typed.length >= MIN_CHARS && term !== typed;

  const communities = useMemo<CommunityOut[]>(() => {
    const seen = new Set<string>();
    return (query.data?.pages ?? []).flatMap((p) => p.items).filter((c) => !seen.has(c.id) && !!seen.add(c.id));
  }, [query.data]);

  let body;
  if (me.isPending) {
    body = (
      <View style={styles.center}>
        <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel="Carregando" color={colors.ink} />
      </View>
    );
  } else if (me.isError) {
    body = <ErrorState message={errorMessage(me.error)} onRetry={() => me.refetch()} />;
  } else if (!allowed) {
    body = <DiscoverRestricted />;
  } else if (typed.length < MIN_CHARS) {
    body = <Text tone="muted">Digite ao menos 2 letras para buscar comunidades</Text>;
  } else if (waiting || query.isPending) {
    body = (
      <View style={styles.center}>
        <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel="Buscando" color={colors.ink} />
      </View>
    );
  } else if (query.isError && communities.length === 0) {
    body = <ErrorState message={errorMessage(query.error)} onRetry={() => query.refetch()} />;
  } else if (communities.length === 0) {
    body = <Text tone="muted">Nenhuma comunidade encontrada</Text>;
  } else {
    body = (
      <FlatList
        style={styles.list}
        data={communities}
        keyExtractor={(c) => c.id}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) => <CommunityCard community={item} onOpen={() => router.push(communityHref(item.id))} />}
        ItemSeparatorComponent={Gap}
        ListFooterComponent={
          <View style={styles.footer}>
            {query.isFetchNextPageError ? (
              <ErrorState message={errorMessage(query.error)} onRetry={() => query.fetchNextPage()} />
            ) : query.hasNextPage ? (
              <Button
                label={query.isFetchingNextPage ? "Carregando…" : "Carregar mais"}
                variant="ghost"
                disabled={query.isFetchingNextPage}
                onPress={() => query.fetchNextPage()}
              />
            ) : null}
          </View>
        }
      />
    );
  }

  return (
    <Screen>
      <Button label="Voltar" variant="ghost" onPress={() => router.back()} />
      <Text variant="title" accessibilityRole="header">
        Descobrir comunidades
      </Text>
      {allowed ? (
        <Field label="Buscar comunidades" value={text} onChangeText={setText} maxLength={MAX_CHARS} autoFocus />
      ) : null}
      {body}
    </Screen>
  );
}

const Gap = () => <View style={styles.gap} />;

const styles = StyleSheet.create({
  list: { flex: 1 },
  gap: { height: tokens.space.md },
  center: { padding: tokens.space.xl, alignItems: "center" },
  footer: { paddingVertical: tokens.space.md },
});
