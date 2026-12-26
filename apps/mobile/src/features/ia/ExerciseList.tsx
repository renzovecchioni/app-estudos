import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { choiceLetter, type ExerciseView } from "./generation";

/**
 * Exercícios ou simulado, em texto puro. A resposta e a explicação ficam escondidas até o aluno tocar
 * (cada questão tem o seu botão, com o estado em texto e em `accessibilityState.expanded`).
 */
export function ExerciseList({ items }: { items: ExerciseView[] }) {
  return (
    <View style={styles.list}>
      {items.map((item, i) => (
        <Exercise key={i} index={i} item={item} />
      ))}
    </View>
  );
}

function Exercise({ index, item }: { index: number; item: ExerciseView }) {
  const [shown, setShown] = useState(false);
  const answer = item.answerIndex === null ? null : `${choiceLetter(item.answerIndex)}) ${item.choices[item.answerIndex]}`;
  const canReveal = answer !== null || item.explanation !== "";
  return (
    <Card testID={`exercise-${index + 1}`} style={styles.card}>
      <Text variant="label">{`Questão ${index + 1}`}</Text>
      <Text selectable>{item.statement}</Text>
      {item.choices.map((choice, j) => (
        <Text key={j} selectable>{`${choiceLetter(j)}) ${choice}`}</Text>
      ))}
      {canReveal ? (
        <Button
          label={shown ? "Esconder resposta" : "Mostrar resposta"}
          variant="ghost"
          expanded={shown}
          onPress={() => setShown((v) => !v)}
        />
      ) : null}
      {shown ? (
        <View style={styles.answer} accessibilityLiveRegion="polite">
          {answer !== null ? (
            <Text variant="label" selectable>{`Resposta: ${answer}`}</Text>
          ) : null}
          {item.explanation !== "" ? <Text selectable>{item.explanation}</Text> : null}
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  list: { gap: tokens.space.md },
  card: { gap: tokens.space.sm },
  answer: { gap: tokens.space.xs },
});
