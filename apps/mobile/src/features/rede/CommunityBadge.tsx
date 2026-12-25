import { useRouter } from "expo-router";
import { Users } from "lucide-react-native";
import { Pressable, StyleSheet, View } from "react-native";

import { useMe } from "@/api/productivity";
import type { NamedRef } from "@/api/types";
import { communityHref } from "@/features/comunidades/routes";
import { canDiscover } from "@/lib/participation";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

/**
 * Selo da comunidade de um post. O nome de uma comunidade pública é dado público do post, mas quem
 * não pode ver comunidades (menor restrito, sem nome de usuário) levaria um 404: para essas pessoas
 * e enquanto o perfil carrega, é só texto, sem toque.
 */
export function CommunityBadge({ community }: { community: NamedRef }) {
  const router = useRouter();
  const { colors } = useTheme();
  const me = useMe();
  const canOpen = !!me.data && canDiscover(me.data);
  const content = (
    <View style={styles.row}>
      <Users size={16} color={colors.ink} />
      <Text variant="caption" style={styles.name}>
        {community.name}
      </Text>
    </View>
  );
  if (!canOpen) return <View accessibilityLabel={`Comunidade ${community.name}`}>{content}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Abrir comunidade ${community.name}`}
      onPress={() => router.push(communityHref(community.id), { withAnchor: true })}
      style={styles.touch}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: tokens.space.xs },
  name: { flexShrink: 1 },
  touch: { minHeight: tokens.touch.min, justifyContent: "center", alignSelf: "flex-start" },
});
