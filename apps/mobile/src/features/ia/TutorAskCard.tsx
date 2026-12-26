import { StyleSheet } from "react-native";

import { useQuestion } from "@/api/hooks";
import { Card } from "@/ui/Card";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import type { TutorAsk } from "./tutorAsk";

/**
 * O que a conversa que vai abrir leva: a questão do catálogo (enunciado lido do servidor) ou o texto da
 * publicação, que vai ao campo para ser conferido. Nada disto foi enviado ainda.
 */
export function TutorAskCard({ ask }: { ask: TutorAsk }) {
  const question = useQuestion(ask.questionId ?? "");
  const statement = ask.text ?? question.data?.statement ?? null;
  return (
    <Card style={styles.card}>
      <Text variant="label">{ask.text ? "Questão da publicação" : "Questão da conversa"}</Text>
      {statement ? <Text numberOfLines={5}>{statement}</Text> : <Text tone="muted">Carregando a questão…</Text>}
      <Text variant="caption">
        {ask.text
          ? "O texto vai ao campo de mensagem para você conferir; nada é enviado até você mandar."
          : "O Tutor conhece esta questão. Nada é enviado até você escrever."}
      </Text>
    </Card>
  );
}

const styles = StyleSheet.create({ card: { gap: tokens.space.xs } });
