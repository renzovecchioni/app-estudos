import { Pressable, StyleSheet, View } from "react-native";

import type { CommunityOut } from "@/api/types";
import { plural } from "@/lib/format";
import { Avatar } from "@/ui/Avatar";
import { Badge } from "@/ui/Badge";
import { Card } from "@/ui/Card";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { CATEGORY_LABEL, ROLE_LABEL, VISIBILITY_LABEL } from "./labels";

type Props = { community: CommunityOut; onOpen: () => void };

/** Comunidade numa lista. Selo e papel são sempre texto; o nome é texto puro. */
export function CommunityCard({ community, onOpen }: Props) {
  const category = CATEGORY_LABEL[community.category];
  const visibility = VISIBILITY_LABEL[community.visibility];
  const mine = community.my_role
    ? ROLE_LABEL[community.my_role]
    : community.my_status === "pending"
      ? "Pedido enviado"
      : null;
  const members = plural(community.member_count, "membro", "membros");
  const summary = [category, visibility, mine, members].filter(Boolean).join(", ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Abrir comunidade ${community.name}. ${summary}`}
      onPress={onOpen}
    >
      <Card style={styles.card}>
        <Avatar name={community.name} size={48} fileId={community.image_file_id} />
        <View style={styles.text}>
          <Text variant="heading" numberOfLines={2}>
            {community.name}
          </Text>
          <Text variant="caption">{category}</Text>
          <View style={styles.badges}>
            <Badge label={visibility} tone={community.visibility === "public" ? "info" : "neutral"} />
            {mine ? <Badge label={mine} tone={community.my_role ? "success" : "warning"} /> : null}
          </View>
          <Text variant="caption">{members}</Text>
        </View>
      </Card>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: "row", gap: tokens.space.md },
  text: { flex: 1, gap: tokens.space.xs },
  badges: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
});
