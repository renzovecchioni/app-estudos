import { Check, X } from "lucide-react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { useAnswer, useQuestion, useSolution } from "@/api/hooks";
import { useToggleSaved } from "@/api/learn";
import type { AttemptOut } from "@/api/types";
import { AskTutorButton } from "@/features/ia/AskTutorButton";
import type { QueueItem } from "@/session/queue";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { ChoiceRow, type ChoiceState } from "@/ui/ChoiceRow";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { useTheme, useThemedStyles, type Colors } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

const LETTERS = ["A", "B", "C", "D", "E", "F"];

function parseQueue(raw: string | undefined): QueueItem[] {
  try {
    const value = JSON.parse(raw ?? "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

export default function SessaoScreen() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const { queue: raw } = useLocalSearchParams<{ queue: string }>();
  const queue = useMemo(() => parseQueue(raw), [raw]);
  const [index, setIndex] = useState(0);
  const [correct, setCorrect] = useState(0);

  if (queue.length === 0) {
    return (
      <Screen>
        <Text style={styles.title}>Nada para estudar agora</Text>
        <Button label="Voltar" onPress={() => router.back()} />
      </Screen>
    );
  }

  if (index >= queue.length) {
    return (
      <Screen>
        <Text style={styles.title}>Sessão concluída</Text>
        <Text style={styles.big}>{`${correct} de ${queue.length} certas`}</Text>
        <Button label="Voltar" onPress={() => router.back()} />
      </Screen>
    );
  }

  const isLast = index === queue.length - 1;
  return (
    <QuestionStep
      key={queue[index].questionId}
      item={queue[index]}
      position={`Questão ${index + 1} de ${queue.length}`}
      isLast={isLast}
      onClose={() => router.back()}
      onAnswered={(ok) => ok && setCorrect((c) => c + 1)}
      onNext={() => setIndex((i) => i + 1)}
    />
  );
}

type StepProps = {
  item: QueueItem;
  position: string;
  isLast: boolean;
  onClose: () => void;
  onAnswered: (correct: boolean) => void;
  onNext: () => void;
};

function QuestionStep({ item, position, isLast, onClose, onAnswered, onNext }: StepProps) {
  const styles = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const question = useQuestion(item.questionId);
  const answer = useAnswer();
  const [selected, setSelected] = useState<string | null>(null);
  const [result, setResult] = useState<AttemptOut | null>(null);
  const [failed, setFailed] = useState(false);
  const [showSteps, setShowSteps] = useState(false);
  const sending = useRef(false); // trava o duplo toque: a resposta é enviada uma única vez
  const startedAt = useRef(Date.now());
  const solution = useSolution(item.questionId, result !== null);
  const toggleSaved = useToggleSaved();
  // A API não informa se já estava salva; o PUT é idempotente, então partir de "não salva" é seguro.
  const [saved, setSaved] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  async function toggleSave() {
    setSaveFailed(false);
    try {
      await toggleSaved.mutateAsync({ questionId: item.questionId, saved });
      setSaved(!saved);
    } catch {
      setSaveFailed(true);
    }
  }

  async function send(choice: string) {
    if (sending.current || result) return;
    sending.current = true;
    setSelected(choice);
    setFailed(false);
    try {
      const seconds = Math.max(0, Math.round((Date.now() - startedAt.current) / 1000));
      const out = await answer.mutateAsync({ questionId: item.questionId, answer: choice, seconds });
      setResult(out);
      onAnswered(out.is_correct);
    } catch {
      sending.current = false;
      setFailed(true);
    }
  }

  function stateOf(choice: string): ChoiceState {
    if (result) {
      if (choice === result.correct_answer) return "right";
      if (choice === selected) return "wrong";
      return "idle";
    }
    return choice === selected ? "selected" : "idle";
  }

  const step = solution.data?.step_solution ?? null;
  const tone = result?.is_correct ? colors.right : colors.wrong;

  return (
    <Screen scroll>
      <View style={styles.header}>
        <Button label="Fechar" onPress={onClose} variant="ghost" />
        <View style={styles.headerText}>
          <Text style={styles.small}>{item.topicName}</Text>
          <Text style={styles.small}>{position}</Text>
        </View>
      </View>

      {question.isError ? (
        <ErrorState onRetry={() => question.refetch()} />
      ) : question.data ? (
        <>
          <Text style={styles.statement}>{question.data.statement}</Text>
          <View style={styles.choices}>
            {question.data.choices.map((choice, i) => (
              <ChoiceRow
                key={choice}
                letter={LETTERS[i]}
                text={choice}
                state={stateOf(choice)}
                disabled={selected !== null}
                onPress={() => send(choice)}
              />
            ))}
          </View>
        </>
      ) : null}

      {failed && selected ? (
        <>
          <ErrorText>Não foi possível enviar a resposta.</ErrorText>
          <Button label="Tentar de novo" onPress={() => send(selected)} variant="ghost" />
        </>
      ) : null}

      {result ? (
        <Card color={tone.bg} style={styles.result}>
          <View style={styles.resultTitle}>
            {result.is_correct ? (
              <Check size={20} color={tone.fg} strokeWidth={3} />
            ) : (
              <X size={20} color={tone.fg} strokeWidth={3} />
            )}
            <Text style={[styles.resultWord, { color: tone.fg }]}>
              {result.is_correct ? "Certo" : "Errado"}
            </Text>
          </View>
          <Text style={styles.body}>{`Resposta certa: ${result.correct_answer}`}</Text>
          <Text style={styles.body}>{result.short_solution}</Text>
          {step ? (
            showSteps ? (
              <Text style={styles.body}>{step}</Text>
            ) : (
              <Button label="Ver passo a passo" onPress={() => setShowSteps(true)} variant="ghost" />
            )
          ) : null}
        </Card>
      ) : null}

      {result ? (
        <Button
          label={saved ? "Remover dos salvos" : "Salvar questão"}
          variant="ghost"
          disabled={toggleSaved.isPending}
          onPress={toggleSave}
        />
      ) : null}
      {saveFailed ? <ErrorText>Não foi possível atualizar as questões salvas.</ErrorText> : null}

      {result ? <AskTutorButton ask={{ questionId: item.questionId, subjectId: item.subjectId }} returnHere /> : null}

      {result ? <Button label={isLast ? "Concluir" : "Próxima"} onPress={onNext} /> : null}
    </Screen>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
  title: { fontFamily: tokens.font.title, fontSize: 32, color: c.ink, marginTop: tokens.space.xl },
  big: { fontFamily: tokens.font.title, fontSize: 48, color: c.ink },
  header: { flexDirection: "row", alignItems: "center", gap: tokens.space.md },
  headerText: { flex: 1 },
  small: { fontFamily: tokens.font.bodyMedium, fontSize: 13, color: c.muted },
  statement: { fontFamily: tokens.font.titleMedium, fontSize: 20, lineHeight: 28, color: c.ink },
  choices: { gap: tokens.space.sm },
  result: { gap: tokens.space.sm },
  resultTitle: { flexDirection: "row", alignItems: "center", gap: tokens.space.sm },
  resultWord: { fontFamily: tokens.font.title, fontSize: 22 },
  body: { fontFamily: tokens.font.body, fontSize: 16, lineHeight: 24, color: c.onPastel },
});
