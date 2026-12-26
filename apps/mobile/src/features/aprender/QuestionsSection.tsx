import { useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { useTopics } from "@/api/hooks";
import {
  useAttemptHistory,
  useScopedQuestions,
  useSubjectCards,
  useToggleSaved,
} from "@/api/learn";
import type { QuestionScope } from "@/api/types";
import { OwnContent } from "@/features/aprender/OwnContent";
import { formatBrDate } from "@/lib/date";
import type { QueueItem } from "@/session/queue";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { Chip } from "@/ui/Chip";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

const SCOPES: { value: QuestionScope; label: string; empty: string }[] = [
  { value: "new", label: "Novas", empty: "Nenhuma questão nova." },
  { value: "wrong", label: "Erradas", empty: "Nenhum erro por revisar." },
  { value: "saved", label: "Salvas", empty: "Nenhuma questão salva." },
  { value: "all", label: "Todas", empty: "Esta matéria ainda não tem questões." },
];

export function QuestionsSection({ subjectId }: { subjectId: string }) {
  const router = useRouter();
  const [scope, setScope] = useState<QuestionScope>("new");
  const [topicId, setTopicId] = useState<string | undefined>(undefined);
  const topics = useTopics(subjectId);
  const questions = useScopedQuestions(subjectId, scope, topicId);
  const history = useAttemptHistory(subjectId);
  const toggle = useToggleSaved();
  const cards = useSubjectCards();
  const isOwn = cards.data?.find((c) => c.subject_id === subjectId)?.is_catalog === false;
  // Matéria própria sem assuntos: a orientação de "Meu conteúdo" já explica o vazio.
  const noTopicsYet = isOwn && topics.data?.length === 0;
  const [message, setMessage] = useState<string | null>(null);

  const list = questions.data?.pages.flat() ?? [];
  const attempts = history.data?.pages.flat() ?? [];

  function solve() {
    const queue: QueueItem[] = list.map((q) => ({
      questionId: q.id,
      topicName: q.topic_name,
      kind: "new",
      subjectId,
    }));
    router.push({ pathname: "/sessao", params: { queue: JSON.stringify(queue) } });
  }

  async function toggleSaved(id: string, saved: boolean) {
    setMessage(null);
    try {
      await toggle.mutateAsync({ questionId: id, saved });
    } catch {
      setMessage("Não foi possível atualizar as questões salvas. Tente de novo.");
    }
  }

  return (
    <View style={styles.wrap}>
      <View style={styles.chips}>
        {SCOPES.map((s) => (
          <Chip key={s.value} label={s.label} active={s.value === scope} onPress={() => setScope(s.value)} />
        ))}
      </View>
      <View style={styles.chips}>
        <Chip label="Todos" active={topicId === undefined} onPress={() => setTopicId(undefined)} />
        {(topics.data ?? []).map((t) => (
          <Chip key={t.id} label={t.name} active={t.id === topicId} onPress={() => setTopicId(t.id)} />
        ))}
      </View>
      <ErrorText>{message}</ErrorText>

      {questions.isError ? (
        <ErrorState onRetry={() => questions.refetch()} />
      ) : questions.data && list.length === 0 && !noTopicsYet ? (
        <Text tone="muted">{SCOPES.find((s) => s.value === scope)!.empty}</Text>
      ) : null}

      {list.length > 0 ? <Button label="Resolver" onPress={solve} /> : null}
      {list.map((q, i) => {
        const action = q.saved ? "Remover dos salvos" : "Salvar";
        return (
          <Card key={q.id} style={styles.item}>
            <Text numberOfLines={3}>{q.statement}</Text>
            <Text variant="caption">{q.topic_name}</Text>
            <Button
              label={action}
              variant="ghost"
              disabled={toggle.isPending}
              onPress={() => toggleSaved(q.id, q.saved)}
              accessibilityLabel={`${action} questão ${i + 1}`}
            />
          </Card>
        );
      })}

      {questions.hasNextPage ? (
        <Button
          label="Ver mais questões"
          variant="ghost"
          disabled={questions.isFetchingNextPage}
          onPress={() => questions.fetchNextPage()}
        />
      ) : null}

      {isOwn ? <OwnContent subjectId={subjectId} /> : null}

      <Button label="Caderno de erros" variant="ghost" onPress={() => router.push("/aprender/erros")} />

      <Text variant="heading">Histórico de tentativas</Text>
      {history.isError && !history.data ? (
        <ErrorState onRetry={() => history.refetch()} />
      ) : history.data && attempts.length === 0 ? (
        <Text tone="muted">Nenhuma tentativa ainda.</Text>
      ) : null}
      {attempts.map((a) => (
        <Card key={a.id} style={styles.item}>
          <Text variant="label">{a.is_correct ? "Certa" : "Errada"}</Text>
          <Text numberOfLines={2}>{a.statement}</Text>
          <Text variant="caption">{`${a.topic_name} · ${formatBrDate(a.created_at)}`}</Text>
        </Card>
      ))}
      {history.hasNextPage ? (
        <Button
          label="Ver mais"
          variant="ghost"
          disabled={history.isFetchingNextPage}
          onPress={() => history.fetchNextPage()}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.md },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
  item: { gap: tokens.space.xs },
});
