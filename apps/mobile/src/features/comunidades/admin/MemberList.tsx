import { useMemo, type ReactNode } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { useMembers } from "@/api/communities";
import type { MemberOut } from "@/api/types";
import { listErrorMessage } from "@/features/rede/PostList";
import { Button } from "@/ui/Button";
import { ErrorState } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { PersonRow } from "./PersonRow";

type Props = {
  communityId: string;
  /** Quem entra na lista (ex.: tirar a própria pessoa e quem já está no canal). */
  keep: (member: MemberOut) => boolean;
  /** As ações de cada pessoa. */
  action: (member: MemberOut) => ReactNode;
  empty: string;
};

/** Membros ativos da comunidade (paginados, sem repetidos), cada um com as ações que a tela escolhe. */
export function MemberList({ communityId, keep, action, empty }: Props) {
  const { colors } = useTheme();
  const members = useMembers(communityId);
  const rows = useMemo(() => {
    const seen = new Set<string>();
    const out: MemberOut[] = [];
    for (const page of members.data?.pages ?? []) {
      for (const m of page.items) {
        if (!seen.has(m.id)) {
          seen.add(m.id);
          out.push(m);
        }
      }
    }
    return out;
  }, [members.data]);

  if (members.isPending) {
    return (
      <View style={styles.center}>
        <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel="Carregando membros" color={colors.ink} />
      </View>
    );
  }
  if (members.isError && rows.length === 0) {
    return <ErrorState message={listErrorMessage(members.error)} onRetry={() => members.refetch()} />;
  }
  const shown = rows.filter(keep);
  return (
    <View style={styles.list}>
      {shown.length === 0 ? <Text tone="muted">{empty}</Text> : null}
      {shown.map((m) => (
        <PersonRow key={m.id} person={m}>
          {action(m)}
        </PersonRow>
      ))}
      {members.hasNextPage ? (
        <Button
          label={members.isFetchingNextPage ? "Carregando…" : "Carregar mais membros"}
          variant="ghost"
          disabled={members.isFetchingNextPage}
          onPress={() => members.fetchNextPage()}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { padding: tokens.space.lg, alignItems: "center" },
  list: { gap: tokens.space.sm },
});
