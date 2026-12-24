import { StyleSheet, View } from "react-native";

import type { AuthorOut } from "@/api/types";
import { relativeTime } from "@/lib/date";
import { Avatar } from "@/ui/Avatar";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

/** Nome que aparece para as pessoas: o de exibição, senão o @usuário. */
export const authorName = (author: AuthorOut): string =>
  author.display_name ?? (author.username ? `@${author.username}` : "Usuário");

/** Como citar a pessoa numa ação ("Bloquear @ana"): o @usuário, senão o nome. */
export const authorHandle = (author: AuthorOut): string =>
  author.username ? `@${author.username}` : authorName(author);

type Props = { author: AuthorOut; createdAt: string; size?: number };

/** Avatar, nome, @usuário e há quanto tempo (comentários e publicações). */
export function AuthorLine({ author, createdAt, size = 40 }: Props) {
  const name = authorName(author);
  const when = relativeTime(createdAt);
  const detail = author.display_name && author.username ? `@${author.username} · ${when}` : when;
  return (
    <View style={styles.row}>
      <Avatar name={name} size={size} fileId={author.avatar_file_id} />
      <View style={styles.text}>
        <Text variant="label" numberOfLines={1}>
          {name}
        </Text>
        <Text variant="caption" numberOfLines={1}>
          {detail}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: tokens.space.sm },
  text: { flex: 1 },
});
