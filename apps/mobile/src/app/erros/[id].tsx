import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { useConfirmMistake, useMistakes, useQuestion, useSolution } from "@/api/hooks";
import { formatBrDate } from "@/lib/date";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Screen } from "@/ui/Screen";
import { tokens } from "@/ui/tokens";

const MAX_NOTE = 2000;

export default function ErroDetalhe() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const mistakes = useMistakes(false);
  const mistake = mistakes.data?.find((m) => m.id === id);
  const questionId = mistake?.question_id ?? "";
  const question = useQuestion(questionId);
  const solution = useSolution(questionId, !!mistake);
  const confirm = useConfirmMistake();
  const [note, setNote] = useState<string | null>(null);
  const [showSteps, setShowSteps] = useState(false);

  if (mistakes.isError || question.isError || solution.isError) {
    return (
      <Screen>
        <ErrorState
          onRetry={() => {
            mistakes.refetch();
            question.refetch();
            solution.refetch();
          }}
        />
      </Screen>
    );
  }
  if (mistakes.data && !mistake) {
    return (
      <Screen>
        <Button label="Voltar" variant="ghost" onPress={() => router.back()} />
        <Text style={styles.note}>Erro não encontrado.</Text>
      </Screen>
    );
  }
  if (!mistake) return <Screen><Text style={styles.note}>Carregando…</Text></Screen>;

  const confirmed = mistake.confirmed_at !== null;
  const text = note ?? mistake.note ?? "";

  return (
    <Screen scroll>
      <Button label="Voltar" variant="ghost" onPress={() => router.back()} />
      <Text style={styles.title}>{mistake.topic_name}</Text>
      <Text style={styles.note}>{formatBrDate(mistake.created_at)}</Text>
      {confirmed ? <Text style={styles.badge}>Confirmado</Text> : null}

      {question.data ? <Text style={styles.statement}>{question.data.statement}</Text> : null}

      {solution.data ? (
        <Card>
          <Text style={styles.label}>Resposta certa</Text>
          <Text style={styles.answer}>{solution.data.correct_answer}</Text>
          <Text style={styles.label}>Solução curta</Text>
          <Text style={styles.body}>{solution.data.short_solution}</Text>
          {solution.data.step_solution !== null ? (
            showSteps ? (
              <Text style={styles.body}>{solution.data.step_solution}</Text>
            ) : (
              <Button label="Ver passo a passo" variant="ghost" onPress={() => setShowSteps(true)} />
            )
          ) : null}
        </Card>
      ) : null}

      <Field label="Anotação" value={text} onChangeText={setNote} maxLength={MAX_NOTE} multiline />
      <ErrorText>{confirm.isError ? "Não foi possível confirmar. Tente de novo." : null}</ErrorText>
      {!confirmed ? (
        <Button
          label="Confirmar que errei"
          disabled={confirm.isPending}
          onPress={() => confirm.mutate({ id: mistake.id, note: text.trim() || null })}
        />
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { fontFamily: tokens.font.title, fontSize: 28, color: tokens.colors.ink },
  statement: { fontFamily: tokens.font.body, fontSize: 17, lineHeight: 24, color: tokens.colors.ink },
  label: { fontFamily: tokens.font.bodyMedium, fontSize: 13, color: "#55554F" },
  answer: { fontFamily: tokens.font.title, fontSize: 20, color: tokens.colors.ink },
  body: { fontFamily: tokens.font.body, fontSize: 16, lineHeight: 22, color: tokens.colors.ink },
  note: { fontFamily: tokens.font.body, fontSize: 13, color: "#55554F" },
  badge: { fontFamily: tokens.font.bodyMedium, fontSize: 14, color: tokens.colors.ink },
});
