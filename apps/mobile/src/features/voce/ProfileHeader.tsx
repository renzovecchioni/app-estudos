import { useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";

import { useMe } from "@/api/productivity";
import { Avatar } from "@/ui/Avatar";
import { Button } from "@/ui/Button";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

const VISIBILITY: Record<string, string> = {
  private: "Perfil privado",
  followers: "Perfil só para seguidores",
  public: "Perfil público",
};

/** Cabeçalho da aba Você. Seguidores e comunidades só existem a partir das fases de rede. */
export function ProfileHeader() {
  const router = useRouter();
  const me = useMe();
  if (!me.data) return null;
  const { display_name, username, bio, email, profile_visibility } = me.data;
  const title = display_name ?? email;
  return (
    <View style={styles.row}>
      <Avatar name={title} size={64} />
      <View style={styles.info}>
        <Text variant="heading">{title}</Text>
        {username ? <Text variant="caption">@{username}</Text> : null}
        {bio ? <Text variant="body">{bio}</Text> : null}
        <Text variant="caption">{VISIBILITY[profile_visibility] ?? "Perfil privado"}</Text>
        <Button label="Editar perfil" variant="ghost" onPress={() => router.push("/voce/editar-perfil")} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: tokens.space.md, alignItems: "flex-start" },
  info: { flex: 1, gap: tokens.space.xs },
});
