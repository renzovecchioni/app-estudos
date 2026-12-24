import { useLocalSearchParams, useRouter } from "expo-router";
import { Lock, Newspaper, UserX } from "lucide-react-native";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { ApiError } from "@/api/client";
import { useProfile, useProfilePosts } from "@/api/social";
import { ProfileHead } from "@/features/rede/ProfileHead";
import { PostList } from "@/features/rede/PostList";
import { Button } from "@/ui/Button";
import { EmptyState } from "@/ui/EmptyState";
import { ErrorState } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

export default function PerfilScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const { username } = useLocalSearchParams<{ username: string }>();
  const name = username ?? "";
  const profile = useProfile(name);
  // O 404 vale mais que o dado guardado: perfil bloqueado ou que ficou privado não continua na tela.
  const notFound = profile.error instanceof ApiError && profile.error.status === 404;
  const data = notFound ? undefined : profile.data;
  // Perfil só para seguidores: sem seguimento aceito não há o que listar (e nem se pergunta ao servidor).
  const locked =
    !!data && data.visibility === "followers" && !data.relationship.is_self && data.relationship.following !== "accepted";
  const posts = useProfilePosts(data && !locked ? name : "");
  // Aberto sem tela anterior (link direto) não há para onde voltar: vai para a Rede.
  const goBack = () => (router.canGoBack() ? router.back() : router.replace("/rede"));
  const back = <Button label="Voltar" variant="ghost" onPress={goBack} />;

  if (!data) {
    // Mensagem igual para perfil inexistente, privado ou bloqueado: nenhuma pista de qual deles é.
    return (
      <Screen scroll>
        {back}
        {notFound ? (
          <EmptyState icon={UserX} title="Perfil não encontrado" message="Este perfil não existe ou não está disponível." />
        ) : profile.isError ? (
          <ErrorState message="Não foi possível carregar o perfil." onRetry={() => profile.refetch()} />
        ) : (
          <View style={styles.center}>
            <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel="Carregando perfil" color={colors.ink} />
          </View>
        )}
      </Screen>
    );
  }

  const header = (
    <>
      {back}
      <ProfileHead profile={data} onLeave={goBack} />
    </>
  );

  if (locked) {
    return (
      <Screen scroll>
        {header}
        <EmptyState
          icon={Lock}
          title="Siga para ver as publicações"
          message="Este perfil mostra as publicações só para quem o segue."
        />
      </Screen>
    );
  }

  return (
    <Screen>
      <PostList
        query={posts}
        header={header}
        empty={
          <EmptyState
            icon={Newspaper}
            title={data.relationship.is_self ? "Você ainda não publicou" : "Nenhuma publicação ainda"}
            message={data.relationship.is_self ? "Suas publicações aparecem aqui." : "Quando houver publicações, elas aparecem aqui."}
          />
        }
      />
    </Screen>
  );
}

const styles = StyleSheet.create({ center: { padding: tokens.space.xl, alignItems: "center" } });
