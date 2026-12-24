import type { InfiniteData, UseInfiniteQueryResult } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useMemo, type ReactNode } from "react";
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, View } from "react-native";

import { ApiError } from "@/api/client";
import type { PostOut } from "@/api/types";
import { Button } from "@/ui/Button";
import { ErrorState } from "@/ui/ErrorState";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { PostCard } from "./PostCard";
import { postHref, profileHref } from "./routes";

type Props = {
  query: UseInfiniteQueryResult<InfiniteData<{ items: PostOut[] }>, Error>;
  /** Título, abas e atalhos: rolam junto com a lista e continuam visíveis em erro e vazio. */
  header: ReactNode;
  /** Mostrado quando a lista carregou e não há nenhuma publicação. */
  empty: ReactNode;
  testID?: string;
  /** Espaço no fim da lista, para um botão flutuante não cobrir o último cartão. */
  bottomInset?: number;
};

/** O texto cru do servidor vem sem acento: só o 429 tem mensagem própria; o resto é genérico. */
export function listErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 429) {
    return "Muitas tentativas. Aguarde um instante e tente de novo.";
  }
  return "Não foi possível carregar. Tente de novo.";
}

/**
 * Junta as páginas e tira os repetidos: o ranking de "Para você" é recalculado a cada página e
 * pode devolver o mesmo post de novo (e um `id` repetido quebraria a chave da lista).
 */
export function flattenPosts(data: InfiniteData<{ items: PostOut[] }> | undefined): PostOut[] {
  const seen = new Set<string>();
  const posts: PostOut[] = [];
  for (const page of data?.pages ?? []) {
    for (const post of page.items) {
      if (seen.has(post.id)) continue;
      seen.add(post.id);
      posts.push(post);
    }
  }
  return posts;
}

/** Lista de publicações com carregando, erro, vazio, puxar para atualizar e "Carregar mais". */
export function PostList({ query, header, empty, testID, bottomInset = tokens.space.lg }: Props) {
  const router = useRouter();
  const { colors } = useTheme();
  const posts = useMemo(() => flattenPosts(query.data), [query.data]);

  // Falha de "Carregar mais" ou de atualização com a lista já cheia: o TanStack mantém os dados e
  // `isError`, então a mensagem vai no rodapé (sem esconder os cartões) até a nova tentativa começar.
  const failedWithPosts = query.isError && !query.isFetching && posts.length > 0;

  let placeholder: ReactNode = empty;
  if (query.isPending) {
    placeholder = (
      <View style={styles.center}>
        <ActivityIndicator
          accessibilityRole="progressbar"
          accessibilityLabel="Carregando publicações"
          color={colors.ink}
        />
      </View>
    );
  } else if (query.isError) {
    placeholder = <ErrorState message={listErrorMessage(query.error)} onRetry={() => query.refetch()} />;
  }

  return (
    <FlatList
      testID={testID}
      style={styles.list}
      contentContainerStyle={[styles.content, { paddingBottom: bottomInset }]}
      data={posts}
      keyExtractor={(post) => post.id}
      ListHeaderComponent={<View style={styles.header}>{header}</View>}
      // Um `View`, não um Fragment: o react-native-web clona este elemento com `onLayout` e `style`,
      // e um Fragment só aceita `key`, `ref` e `children` (aviso do React a cada renderização).
      ListEmptyComponent={<View>{placeholder}</View>}
      renderItem={({ item }) => (
        <PostCard
          post={item}
          compact
          onOpen={() => router.push(postHref(item.id))}
          onOpenAuthor={item.author.username ? () => router.push(profileHref(item.author.username!)) : undefined}
        />
      )}
      ItemSeparatorComponent={Gap}
      ListFooterComponent={
        failedWithPosts ? (
          <View style={styles.more}>
            <ErrorState
              message={listErrorMessage(query.error)}
              onRetry={() => (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())}
            />
          </View>
        ) : query.hasNextPage ? (
          <View style={styles.more}>
            <Button
              label={query.isFetchingNextPage ? "Carregando…" : "Carregar mais"}
              variant="ghost"
              disabled={query.isFetchingNextPage}
              onPress={() => query.fetchNextPage()}
            />
          </View>
        ) : undefined
      }
      refreshControl={
        <RefreshControl
          refreshing={query.isRefetching && !query.isFetchingNextPage}
          onRefresh={async () => {
            await query.refetch();
          }}
          tintColor={colors.ink}
        />
      }
    />
  );
}

const Gap = () => <View style={styles.gap} />;

const styles = StyleSheet.create({
  list: { flex: 1 },
  content: { flexGrow: 1 },
  header: { gap: tokens.space.md, marginBottom: tokens.space.md },
  gap: { height: tokens.space.md },
  center: { padding: tokens.space.xl, alignItems: "center" },
  more: { marginTop: tokens.space.md },
});
