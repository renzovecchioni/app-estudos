import { useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";

import { useMe } from "@/api/productivity";
import type { PublicProfile } from "@/api/types";
import { plural } from "@/lib/format";
import { canParticipate } from "@/lib/participation";
import { Avatar } from "@/ui/Avatar";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { FollowButton } from "./FollowButton";
import { ProfileMenu } from "./ProfileMenu";
import { RestrictedBanner } from "./RestrictedBanner";

type Props = { profile: PublicProfile; onLeave: () => void };

/** Cabeçalho do perfil público: o que o servidor devolve (sem e-mail, nascimento nem desempenho). */
export function ProfileHead({ profile, onLeave }: Props) {
  const router = useRouter();
  const me = useMe();
  const participates = !!me.data && canParticipate(me.data);
  const { relationship: rel } = profile;
  const handle = profile.username ? `@${profile.username}` : null;
  const name = profile.display_name ?? handle ?? "Usuário";
  return (
    <View style={styles.box}>
      <View style={styles.top}>
        <Avatar name={name} size={72} fileId={profile.avatar_file_id} />
        <View style={styles.names}>
          <Text variant="title" accessibilityRole="header" numberOfLines={2} style={styles.name}>
            {profile.display_name ?? name}
          </Text>
          {profile.display_name && handle ? <Text variant="caption">{handle}</Text> : null}
        </View>
        {!rel.is_self ? <ProfileMenu userId={profile.id} handle={handle ?? name} onLeave={onLeave} /> : null}
      </View>
      {profile.bio ? <Text>{profile.bio}</Text> : null}
      {profile.interests.length > 0 ? (
        <View style={styles.interests}>
          {profile.interests.map((interest) => (
            <Badge key={interest} label={interest} />
          ))}
        </View>
      ) : null}
      <View style={styles.counts}>
        <Text variant="label">{plural(profile.followers_count, "seguidor", "seguidores")}</Text>
        <Text variant="label">{`${profile.following_count} seguindo`}</Text>
        <Text variant="label">{plural(profile.posts_count, "publicação", "publicações")}</Text>
      </View>
      {rel.is_self ? (
        <Button label="Editar perfil" variant="ghost" onPress={() => router.push("/voce/editar-perfil")} />
      ) : me.data ? (
        <>
          {!participates ? <RestrictedBanner /> : null}
          {/* Quem deixou de participar (ficou sem @usuário) ainda pode deixar de seguir ou cancelar o pedido. */}
          {participates || rel.following !== "none" ? <FollowButton profile={profile} /> : null}
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: tokens.space.md },
  top: { flexDirection: "row", alignItems: "center", gap: tokens.space.md },
  names: { flex: 1, gap: tokens.space.xs },
  name: { fontSize: 24 },
  interests: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
  counts: { flexDirection: "row", flexWrap: "wrap", columnGap: tokens.space.lg, rowGap: tokens.space.xs },
});
