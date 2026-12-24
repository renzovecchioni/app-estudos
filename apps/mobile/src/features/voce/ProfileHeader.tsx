import { useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";

import { useMe } from "@/api/productivity";
import { useFollowRequests, useProfile } from "@/api/social";
import { requestsHref } from "@/features/rede/routes";
import { plural } from "@/lib/format";
import { Avatar } from "@/ui/Avatar";
import { Button } from "@/ui/Button";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

const VISIBILITY: Record<string, string> = {
  private: "Perfil privado",
  followers: "Perfil só para seguidores",
  public: "Perfil público",
};

/** Cabeçalho da aba Você: perfil, contagens reais da Rede e atalhos (Salvos, Pedidos, Bloqueados). */
export function ProfileHeader() {
  const router = useRouter();
  const me = useMe();
  const username = me.data?.username ?? "";
  // Seguidores e seguindo vêm do servidor (a contagem só vale para quem tem @usuario).
  const profile = useProfile(username);
  const requests = useFollowRequests();
  if (!me.data) return null;
  const { display_name, bio, email, profile_visibility, avatar_file_id } = me.data;
  const title = display_name ?? email;
  const pending = requests.data?.length ?? 0;
  return (
    <View style={styles.box}>
      <View style={styles.row}>
        <Avatar name={title} size={64} fileId={avatar_file_id} />
        <View style={styles.info}>
          <Text variant="heading">{title}</Text>
          {username ? <Text variant="caption">@{username}</Text> : null}
          {bio ? <Text variant="body">{bio}</Text> : null}
          <Text variant="caption">{VISIBILITY[profile_visibility] ?? "Perfil privado"}</Text>
          {profile.data ? (
            <View style={styles.counts}>
              <Text variant="label">{plural(profile.data.followers_count, "seguidor", "seguidores")}</Text>
              <Text variant="label">{`${profile.data.following_count} seguindo`}</Text>
            </View>
          ) : null}
          <Button label="Editar perfil" variant="ghost" onPress={() => router.push("/voce/editar-perfil")} />
        </View>
      </View>
      {!username ? (
        <View style={styles.pick}>
          <Text>Escolha um nome de usuário para aparecer na Rede.</Text>
          <Button
            label="Escolher nome de usuário"
            variant="ghost"
            onPress={() => router.push("/voce/editar-perfil")}
          />
        </View>
      ) : null}
      <View style={styles.shortcuts}>
        <Button label="Salvos" variant="ghost" onPress={() => router.push("/rede/salvos")} />
        {pending > 0 ? (
          <Button label={`Pedidos (${pending})`} variant="ghost" onPress={() => router.push(requestsHref())} />
        ) : null}
        <Button label="Bloqueados" variant="ghost" onPress={() => router.push("/voce/bloqueados")} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: tokens.space.md },
  row: { flexDirection: "row", gap: tokens.space.md, alignItems: "flex-start" },
  info: { flex: 1, gap: tokens.space.xs },
  counts: { flexDirection: "row", gap: tokens.space.md },
  pick: { gap: tokens.space.sm },
  shortcuts: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
});
