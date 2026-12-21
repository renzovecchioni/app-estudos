import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useTopicQuestions, useTopicStats, useTopics } from "@/api/hooks";
import type { QueueItem } from "@/session/queue";
import { Button } from "@/ui/Button";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { useThemedStyles, type Colors } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

export default function AssuntosScreen() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const { subjectId } = useLocalSearchParams<{ subjectId: string }>();
  const topics = useTopics(subjectId);
  const stats = useTopicStats();
  const questions = useTopicQuestions();
  const [message, setMessage] = useState<string | null>(null);

  const statOf = new Map((stats.data ?? []).map((s) => [s.topic_id, s]));

  async function practice(topicId: string, topicName: string) {
    setMessage(null);
    try {
      const list = await questions.mutateAsync(topicId);
      if (list.length === 0) return setMessage("Ainda não há questões neste assunto.");
      const queue: QueueItem[] = list.map((q) => ({
        questionId: q.id,
        topicName,
        kind: "new",
      }));
      router.push({ pathname: "/sessao", params: { queue: JSON.stringify(queue) } });
    } catch {
      setMessage("Não foi possível carregar as questões. Tente de novo.");
    }
  }

  if (topics.isError) {
    return (
      <Screen>
        <ErrorState onRetry={() => topics.refetch()} />
      </Screen>
    );
  }

  return (
    <Screen scroll>
      <Button label="Voltar" variant="ghost" onPress={() => router.back()} />
      <Text style={styles.title}>Assuntos</Text>
      <ErrorText>{message}</ErrorText>
      {topics.data && topics.data.length === 0 ? (
        <Text style={styles.note}>Esta disciplina ainda não tem assuntos.</Text>
      ) : null}
      <View style={styles.list}>
        {(topics.data ?? []).map((t) => {
          const s = statOf.get(t.id);
          return (
            <Pressable
              key={t.id}
              accessibilityRole="button"
              accessibilityLabel={`Praticar ${t.name}`}
              disabled={questions.isPending}
              onPress={() => practice(t.id, t.name)}
              style={styles.row}
            >
              <Text style={styles.name}>{t.name}</Text>
              {s ? <Text style={styles.note}>{`${s.correct} de ${s.attempts} certas`}</Text> : null}
            </Pressable>
          );
        })}
      </View>
    </Screen>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
  title: { fontFamily: tokens.font.title, fontSize: 32, color: c.ink },
  list: { gap: tokens.space.sm },
  row: {
    minHeight: tokens.touch.button,
    padding: tokens.space.md,
    borderRadius: tokens.radius.option,
    backgroundColor: c.surface,
    gap: tokens.space.xs,
  },
  name: { fontFamily: tokens.font.bodyMedium, fontSize: 16, color: c.ink },
  note: { fontFamily: tokens.font.body, fontSize: 13, color: c.muted },
});
