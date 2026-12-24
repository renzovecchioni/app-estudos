import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import type { AuthorOut } from "@/api/types";
import { authorHandle, authorName } from "@/features/rede/AuthorLine";
import { Avatar } from "@/ui/Avatar";
import { Card } from "@/ui/Card";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

export type PersonLike = { id: string; username: string | null; display_name: string | null; avatar_file_id?: string | null };

const asAuthor = (p: PersonLike): AuthorOut => ({ avatar_file_id: null, ...p });
/** Como a pessoa aparece em texto ("Caio Reis", senão "@caio"). */
export const personName = (p: PersonLike): string => authorName(asAuthor(p));
/** Como citar a pessoa num rótulo ("@caio", senão o nome). */
export const personHandle = (p: PersonLike): string => authorHandle(asAuthor(p));

/** Pessoa numa lista de administração; `children` são as ações permitidas. Tudo é texto puro. */
export function PersonRow({ person, children }: { person: PersonLike; children?: ReactNode }) {
  const name = personName(person);
  return (
    <Card style={styles.card}>
      <View style={styles.row}>
        <Avatar name={name} size={40} fileId={person.avatar_file_id ?? null} />
        <View style={styles.text}>
          <Text variant="label" numberOfLines={1}>
            {name}
          </Text>
          {person.display_name && person.username ? (
            <Text variant="caption" numberOfLines={1}>{`@${person.username}`}</Text>
          ) : null}
        </View>
      </View>
      {children}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: tokens.space.sm, padding: tokens.space.md },
  row: { flexDirection: "row", alignItems: "center", gap: tokens.space.sm },
  text: { flex: 1 },
});
