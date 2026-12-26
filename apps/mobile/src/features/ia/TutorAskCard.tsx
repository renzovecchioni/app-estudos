import type { UseQueryResult } from "@tanstack/react-query";
import { StyleSheet } from "react-native";

import type { Question } from "@/api/types";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import type { TutorAsk } from "./tutorAsk";

/**
 * O que a conversa que vai abrir leva: a questão do catálogo (`question`, lida do servidor) ou o texto da
 * publicação, que vai ao campo para ser conferido. Nada disto foi enviado ainda.
 */
export function TutorAskCard({ ask, question }: { ask: TutorAsk; question: UseQueryResult<Question> }) {
  const statement = ask.text ?? question.data?.statement ?? null;
  const failed = !statement && question.isError;
  return (
    <Card style={styles.card}>
      <Text variant="label">{ask.text ? "Questão da publicação" : "Questão da conversa"}</Text>
      {failed ? (
        <>
          <ErrorText>Não foi possível carregar a questão.</ErrorText>
          <Button label="Tentar de novo" variant="ghost" disabled={question.isFetching} onPress={() => void question.refetch()} />
        </>
      ) : statement ? (
        <Text numberOfLines={5}>{statement}</Text>
      ) : (
        <Text tone="muted">Carregando a questão…</Text>
      )}
      {statement ? (
        <Text variant="caption">
          {ask.text
            ? "O texto vai ao campo de mensagem para você conferir; nada é enviado até você mandar."
            : "O Tutor conhece esta questão. Nada é enviado até você escrever."}
        </Text>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({ card: { gap: tokens.space.xs } });
