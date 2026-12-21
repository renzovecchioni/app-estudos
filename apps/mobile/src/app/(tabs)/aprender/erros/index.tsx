import { useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useMistakes } from "@/api/hooks";
import { formatBrDate } from "@/lib/date";
import { Button } from "@/ui/Button";
import { Chip } from "@/ui/Chip";
import { ErrorState } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { subjectColor } from "@/ui/subjectColor";
import { useThemedStyles, type Colors } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

export default function ErrosScreen() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const [onlyUnconfirmed, setOnlyUnconfirmed] = useState(false);
  const mistakes = useMistakes(onlyUnconfirmed);

  return (
    <Screen scroll>
      <Button label="Voltar" variant="ghost" onPress={() => router.back()} />
      <Text style={styles.title}>Erros</Text>
      <View style={styles.filters}>
        <Chip label="Todos" active={!onlyUnconfirmed} onPress={() => setOnlyUnconfirmed(false)} />
        <Chip
          label="Não confirmados"
          active={onlyUnconfirmed}
          onPress={() => setOnlyUnconfirmed(true)}
        />
      </View>
      {mistakes.isError ? (
        <ErrorState onRetry={() => mistakes.refetch()} />
      ) : mistakes.data && mistakes.data.length === 0 ? (
        <View style={styles.empty}>
          <Text style={styles.emptyTitle}>Nenhum erro ainda</Text>
          <Text style={styles.note}>
            Quando você errar uma questão, ela aparece aqui para você reforçar.
          </Text>
        </View>
      ) : (
        <View style={styles.list}>
          {(mistakes.data ?? []).map((m) => (
            <Pressable
              key={m.id}
              accessibilityRole="button"
              accessibilityLabel={`Abrir erro em ${m.topic_name}`}
              onPress={() => router.push({ pathname: "/aprender/erros/[id]", params: { id: m.id } })}
              style={[styles.row, { backgroundColor: subjectColor(m.topic_name).bg }]}
            >
              <View style={styles.rowText}>
                <Text style={styles.name}>{m.topic_name}</Text>
                <Text style={styles.note}>{formatBrDate(m.created_at)}</Text>
              </View>
              {m.confirmed_at ? <Text style={styles.badge}>Confirmado</Text> : null}
            </Pressable>
          ))}
        </View>
      )}
    </Screen>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
  title: { fontFamily: tokens.font.title, fontSize: 32, color: c.ink },
  filters: { flexDirection: "row", gap: tokens.space.sm },
  list: { gap: tokens.space.sm },
  row: {
    minHeight: tokens.touch.button,
    borderRadius: tokens.radius.card,
    padding: tokens.space.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.space.sm,
  },
  rowText: { flex: 1, gap: tokens.space.xs },
  name: { fontFamily: tokens.font.title, fontSize: 18, color: c.onPastel },
  note: { fontFamily: tokens.font.body, fontSize: 13, color: c.onPastelMuted },
  badge: { fontFamily: tokens.font.bodyMedium, fontSize: 13, color: c.onPastel },
  empty: { gap: tokens.space.sm, paddingVertical: tokens.space.xl },
  emptyTitle: { fontFamily: tokens.font.title, fontSize: 22, color: c.ink },
});
