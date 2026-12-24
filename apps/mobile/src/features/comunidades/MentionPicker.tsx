import { useEffect } from "react";
import { ScrollView, StyleSheet, View } from "react-native";

import { useChannelMembers, useMembers } from "@/api/communities";
import type { ChannelOut } from "@/api/types";
import { Chip } from "@/ui/Chip";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

const MAX_SHOWN = 8;
/** Páginas de membros lidas por conta própria enquanto faltam nomes: 200 pessoas. */
const MAX_PAGES = 10;

type Props = {
  communityId: string;
  channel: Pick<ChannelOut, "id" | "visibility">;
  meId: string;
  /** O que foi digitado depois do `@`, em minúsculas. */
  prefix: string;
  onPick: (username: string) => void;
};

/**
 * Membros que leem o canal, filtrados pelo começo do `@username`. A API não tem uma rota só para isso:
 * em canal público são os membros da comunidade; no privado, `/channels/{id}/members` traz quem está
 * nele e os administradores, que o leem sem estar na lista, vêm da lista da comunidade.
 */
export function MentionPicker({ communityId, channel, meId, prefix, onPick }: Props) {
  const isPrivate = channel.visibility === "private";
  const members = useMembers(communityId);
  const inChannel = useChannelMembers(channel.id, { enabled: isPrivate });

  const everyone = members.data?.pages.flatMap((page) => page.items) ?? [];
  const readers = isPrivate
    ? [...(inChannel.data?.items ?? []), ...everyone.filter((m) => m.role === "admin")]
    : everyone;
  const found = new Map(
    readers.flatMap((p) => (p.username?.startsWith(prefix) && p.id !== meId ? [[p.username, p] as const] : [])),
  );

  const { hasNextPage, isFetching, isError, fetchNextPage } = members;
  const pages = members.data?.pages.length ?? 0;
  const more = hasNextPage && !isError && pages < MAX_PAGES && found.size < MAX_SHOWN;
  useEffect(() => {
    if (more && !isFetching) void fetchNextPage();
  }, [more, isFetching, fetchNextPage]);

  const failed = isError || inChannel.isError;
  const loading = !failed && (more || members.isPending || (isPrivate && inChannel.isPending));
  const partial = !failed && !loading && hasNextPage && found.size < MAX_SHOWN;
  return (
    <View style={styles.box}>
      {found.size ? (
        <ScrollView
          horizontal
          accessibilityLabel="Pessoas para mencionar"
          keyboardShouldPersistTaps="handled"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.row}
        >
          {[...found.keys()].slice(0, MAX_SHOWN).map((username) => (
            <Chip
              key={username}
              label={`@${username}`}
              accessibilityLabel={`Mencionar @${username}`}
              onPress={() => onPick(username)}
            />
          ))}
        </ScrollView>
      ) : null}
      {failed ? (
        <Text variant="caption">Não foi possível carregar os membros. Você ainda pode escrever o @nome completo.</Text>
      ) : loading ? (
        <Text variant="caption">Carregando membros…</Text>
      ) : partial ? (
        <Text variant="caption">Nem todos os membros aparecem aqui. Você pode escrever o @nome completo.</Text>
      ) : found.size === 0 ? (
        <Text variant="caption">Nenhum membro deste canal com esse começo de @nome.</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: tokens.space.xs },
  row: { gap: tokens.space.sm },
});
