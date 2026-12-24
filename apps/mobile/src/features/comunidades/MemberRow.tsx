import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import type { MemberOut } from "@/api/types";
import { authorName } from "@/features/rede/AuthorLine";
import { Avatar } from "@/ui/Avatar";
import { Badge } from "@/ui/Badge";
import { Card } from "@/ui/Card";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { ROLE_LABEL } from "./labels";

/** Membro da comunidade; `children` são as ações que a tela permite a quem está vendo. */
export function MemberRow({ member, children }: { member: MemberOut; children?: ReactNode }) {
  const name = authorName(member);
  return (
    <Card style={styles.card}>
      <View style={styles.row}>
        <Avatar name={name} size={40} fileId={member.avatar_file_id} />
        <View style={styles.text}>
          <Text variant="label" numberOfLines={1}>
            {name}
          </Text>
          {member.display_name && member.username ? (
            <Text variant="caption" numberOfLines={1}>{`@${member.username}`}</Text>
          ) : null}
        </View>
        <Badge label={ROLE_LABEL[member.role]} tone={member.role === "member" ? "neutral" : "success"} />
      </View>
      {children}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: tokens.space.md, padding: tokens.space.md },
  row: { flexDirection: "row", alignItems: "center", gap: tokens.space.sm },
  text: { flex: 1 },
});
