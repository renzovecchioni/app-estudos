import { useRouter } from "expo-router";
import { BookOpen, Plus } from "lucide-react-native";
import { Pressable, StyleSheet, View } from "react-native";

import { useSubjectCards } from "@/api/learn";
import type { SubjectCard } from "@/api/types";
import { ResumeBanner } from "@/features/aprender/ResumeBanner";
import { formatDuration } from "@/lib/format";
import { Button } from "@/ui/Button";
import { EmptyState } from "@/ui/EmptyState";
import { ErrorState } from "@/ui/ErrorState";
import { ProgressRing } from "@/ui/ProgressRing";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { subjectColor } from "@/ui/subjectColor";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

const percent = (v: number) => `${Math.round(v * 100)}%`;

function cardSummary(c: SubjectCard): string {
  const progress = c.progress === null ? "sem questões" : `Progresso ${percent(c.progress)}`;
  const accuracy = c.accuracy === null ? "Sem tentativas" : `Acerto ${percent(c.accuracy)}`;
  return `${c.name}. ${progress}. ${formatDuration(c.studied_seconds)} estudados. ${accuracy}`;
}

export default function AprenderScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const cards = useSubjectCards();

  if (cards.isError) {
    return (
      <Screen>
        <ErrorState onRetry={() => cards.refetch()} />
      </Screen>
    );
  }

  return (
    <Screen scroll>
      <View style={styles.header}>
        <Text variant="title">Aprender</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Adicionar matéria"
          onPress={() => router.push("/aprender/adicionar")}
          style={[styles.add, { backgroundColor: colors.ink }]}
        >
          <Plus size={24} color={colors.inverse} />
        </Pressable>
      </View>
      <ResumeBanner />
      <Button label="Começar estudo" onPress={() => router.push("/aprender/foco")} />
      <Button label="Caderno de erros" variant="ghost" onPress={() => router.push("/aprender/erros")} />
      {cards.data && cards.data.length === 0 ? (
        <EmptyState
          icon={BookOpen}
          title="Nenhuma matéria ainda"
          message="Toque em + para adicionar uma matéria e começar a estudar."
        />
      ) : null}
      <View style={styles.grid}>
        {(cards.data ?? []).map((c) => (
          <Pressable
            key={c.subject_id}
            accessibilityRole="button"
            accessibilityLabel={cardSummary(c)}
            onPress={() =>
              router.push({ pathname: "/aprender/[subjectId]", params: { subjectId: c.subject_id } })
            }
            style={[styles.tile, { backgroundColor: subjectColor(c.name).bg }]}
          >
            <ProgressRing value={c.progress} />
            <View style={styles.info}>
              <Text variant="heading" tone="onPastel">
                {c.name}
              </Text>
              <Text variant="caption" tone="onPastelMuted">
                {`${formatDuration(c.studied_seconds)} estudados`}
              </Text>
              <Text variant="caption" tone="onPastelMuted">
                {c.accuracy === null ? "Sem tentativas" : `Acerto ${percent(c.accuracy)}`}
              </Text>
            </View>
          </Pressable>
        ))}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  add: {
    width: tokens.touch.min,
    height: tokens.touch.min,
    borderRadius: tokens.radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.md },
  tile: {
    // Cresce para dividir a linha em dois: a margem lateral menor deixa "Probabilidade" inteira numa tela de 375.
    flexBasis: "47%",
    flexGrow: 1,
    maxWidth: "48%", // um cartão sozinho na linha mantém a largura dos outros
    minHeight: 160,
    borderRadius: tokens.radius.card,
    paddingVertical: tokens.space.md,
    paddingHorizontal: tokens.space.sm,
    justifyContent: "space-between",
    gap: tokens.space.sm,
  },
  info: { gap: 2 },
});
