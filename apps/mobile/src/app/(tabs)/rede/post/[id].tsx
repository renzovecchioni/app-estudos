import { useLocalSearchParams, useRouter } from "expo-router";
import { FileX } from "lucide-react-native";
import { ActivityIndicator, KeyboardAvoidingView, Platform, StyleSheet, View } from "react-native";

import { useMe } from "@/api/productivity";
import { ApiError } from "@/api/client";
import { socialErrorMessage, usePost } from "@/api/social";
import { CommentsSection } from "@/features/rede/CommentsSection";
import { PostActions } from "@/features/rede/PostActions";
import { PostCard } from "@/features/rede/PostCard";
import { profileHref } from "@/features/rede/routes";
import { Button } from "@/ui/Button";
import { EmptyState } from "@/ui/EmptyState";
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
  return "Não foi possível carregar a publicação.";
}

export default function PostScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const post = usePost(id ?? "");
  const me = useMe();
  // Aberta sem tela anterior (link direto) não há para onde voltar: vai para a Rede.
  const goBack = () => (router.canGoBack() ? router.back() : router.replace("/rede"));
  const notFound = post.error instanceof ApiError && post.error.status === 404;

  let body;
  // O 404 vem ANTES do dado: um post aberto e depois apagado, oculto ou bloqueado não fica na tela.
  if (notFound) {
    body = (
      <EmptyState icon={FileX} title="Esta publicação não está disponível" message="Ela pode ter sido apagada ou ficar visível só para outras pessoas." />
    );
  } else if (post.data) {
    const data = post.data;
    const username = data.author.username;
    body = (
      <>
        <PostCard post={data} onOpenAuthor={username ? () => router.push(profileHref(username)) : undefined} />
        <PostActions post={data} isOwn={me.data ? me.data.id === data.author.id : null} onLeave={goBack} />
        <CommentsSection post={data} />
      </>
    );
  } else if (post.isError) {
    body = <ErrorState message={loadMessage(post.error)} onRetry={() => post.refetch()} />;
  } else {
    body = (
      <View style={styles.center}>
        <ActivityIndicator
          accessibilityRole="progressbar"
          accessibilityLabel="Carregando publicação"
          color={colors.ink}
        />
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <Screen scroll>
        <Button label="Voltar" variant="ghost" onPress={goBack} />
        <Text variant="title" accessibilityRole="header">
          Publicação
        </Text>
        {body}
      </Screen>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  center: { padding: tokens.space.xl, alignItems: "center" },
});
