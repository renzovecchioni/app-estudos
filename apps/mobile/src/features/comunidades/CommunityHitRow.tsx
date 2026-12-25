import { Pressable, StyleSheet, View } from "react-native";

import type { CommunityHit } from "@/api/types";
import { plural } from "@/lib/format";
import { Avatar } from "@/ui/Avatar";
import { Card } from "@/ui/Card";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { CATEGORY_LABEL } from "./labels";

/** Resultado da busca da Rede: a API só devolve comunidades públicas, então o selo não repete isso. */
export function CommunityHitRow({ community, onOpen }: { community: CommunityHit; onOpen: () => void }) {
  const category = CATEGORY_LABEL[community.category];
  const members = plural(community.member_count, "membro", "membros");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Abrir comunidade ${community.name}. ${category}, pública, ${members}`}
      onPress={onOpen}
    >
      <Card style={styles.card}>
        <Avatar name={community.name} size={40} fileId={null} />
        <View style={styles.text}>
          <Text variant="label" numberOfLines={2}>
            {community.name}
          </Text>
          <Text variant="caption">{`${category} · Pública · ${members}`}</Text>
        </View>
      </Card>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: "row", alignItems: "center", gap: tokens.space.md, minHeight: tokens.touch.button },
  text: { flex: 1, gap: tokens.space.xs },
});
