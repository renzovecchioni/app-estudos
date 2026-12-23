import { Check, X } from "lucide-react-native";
import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { socialErrorMessage, useAnswerPost } from "@/api/social";
import type { AnswerOut, QuestionView } from "@/api/types";
import { ChoiceRow, type ChoiceState } from "@/ui/ChoiceRow";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

const LETTERS = "ABCDEF";

type Props = { postId: string; question: QuestionView; answerCount: number };

const respondedText = (n: number) =>
  n === 0 ? "Ninguém respondeu ainda" : n === 1 ? "1 pessoa respondeu" : `${n} pessoas responderam`;

/**
 * Questão de múltipla escolha dentro de um post. O gabarito e a explicação só aparecem se o
 * servidor os devolveu (a quem já respondeu e ao autor): este componente só os desenha.
 * A primeira resposta é definitiva, então depois do envio as alternativas ficam desabilitadas.
 */
export function QuestionBlock({ postId, question, answerCount }: Props) {
  const { colors } = useTheme();
  const answer = useAnswerPost();
  // Resposta dada agora, enquanto o post em cache ainda não foi atualizado.
  const [given, setGiven] = useState<{ choice: number; out: AnswerOut } | null>(null);
  const [pending, setPending] = useState<number | null>(null);
  const inFlight = useRef(false); // trava o segundo toque antes mesmo de a tela redesenhar

  const mine = question.my_answer_index ?? given?.choice ?? null;
  const correct = question.correct_index ?? given?.out.correct_index ?? null;
  const explanation = question.explanation ?? given?.out.explanation ?? null;
  const revealed = correct !== null;
  const locked = revealed || mine !== null || pending !== null;

  async function choose(index: number) {
    if (locked || inFlight.current) return;
    inFlight.current = true;
    setPending(index);
    try {
      const out = await answer.mutateAsync({ postId, choiceIndex: index });
      setGiven({ choice: index, out });
    } catch {
      // o erro aparece abaixo (answer.error) e o usuário pode tentar de novo
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  }

  function stateOf(index: number): ChoiceState {
    if (revealed) return index === correct ? "right" : index === mine ? "wrong" : "idle";
    return index === pending ? "selected" : "idle";
  }

  const tone = mine !== null && revealed ? (mine === correct ? colors.right : colors.wrong) : null;
  const Icon = mine === correct ? Check : X;

  return (
    <View style={styles.wrap}>
      <Text variant="label">{question.statement}</Text>
      {question.choices ? (
        question.choices.map((text, i) => (
          <ChoiceRow
            key={i}
            letter={LETTERS[i] ?? String(i + 1)}
            text={text}
            state={stateOf(i)}
            disabled={locked}
            onPress={() => void choose(i)}
          />
        ))
      ) : (
        <Text variant="caption">Questão para discussão nos comentários</Text>
      )}
      <ErrorText>{answer.error && !locked ? socialErrorMessage(answer.error) : null}</ErrorText>
      {tone ? (
        <View style={[styles.result, { backgroundColor: tone.bg }]} accessibilityRole="alert">
          <View testID={`result-icon-${mine === correct ? "right" : "wrong"}`}>
            <Icon size={20} color={tone.fg} strokeWidth={3} />
          </View>
          <Text variant="label" style={{ color: tone.fg }}>
            {mine === correct ? "Correta" : "Incorreta"}
          </Text>
        </View>
      ) : null}
      {revealed && explanation ? (
        <View style={styles.explanation}>
          <Text variant="caption">Explicação</Text>
          <Text>{explanation}</Text>
        </View>
      ) : null}
      {revealed && question.choices ? <Text variant="caption">{respondedText(answerCount)}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.sm },
  result: {
    flexDirection: "row",
    alignItems: "center",
    gap: tokens.space.sm,
    padding: tokens.space.sm,
    borderRadius: tokens.radius.option,
  },
  explanation: { gap: tokens.space.xs },
});
