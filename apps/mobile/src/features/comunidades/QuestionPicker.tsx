import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { socialErrorMessage, useSearch } from "@/api/social";
import { Sheet } from "@/features/rede/Sheet";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { ErrorState } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Text } from "@/ui/Text";
import { subjectColor } from "@/ui/subjectColor";
import { tokens } from "@/ui/tokens";

import type { SharedQuestion } from "./useOutbox";

const MIN_CHARS = 2; // os limites da busca da API
const MAX_CHARS = 80;

type Props = { onPick: (question: SharedQuestion) => void; onClose: () => void };

/**
 * Busca uma questão para compartilhar. Só o enunciado aparece. A busca também acha as das minhas
 * matérias próprias e não diz quais são: por isso o aviso, e a API recusa no envio.
 */
export function QuestionPicker({ onPick, onClose }: Props) {
  const [text, setText] = useState("");
  const search = useSearch(text, "questions");
  const typed = text.trim();
  const waiting = search.term !== typed || search.isPlaceholderData;
  const questions = search.data?.questions ?? [];

  let body;
  if (typed.length < MIN_CHARS) {
    body = <Text tone="muted">Digite ao menos 2 letras</Text>;
  } else if (!waiting && search.isError && !search.isFetching) {
    body = <ErrorState message={socialErrorMessage(search.error)} onRetry={() => search.refetch()} />;
  } else if (waiting || !search.data) {
    body = <Text tone="muted">Buscando…</Text>;
  } else if (questions.length === 0) {
    body = <Text tone="muted">Nenhuma questão encontrada</Text>;
  } else {
    body = questions.map((q) => (
      <Pressable
        key={q.id}
        accessibilityRole="button"
        accessibilityLabel={q.statement_excerpt}
        onPress={() => onPick({ id: q.id, excerpt: q.statement_excerpt })}
      >
        <Card color={subjectColor(q.subject_name).bg} style={styles.card}>
          <Text tone="onPastel">{q.statement_excerpt}</Text>
          <Text variant="caption" tone="onPastelMuted">
            {q.subject_name}
          </Text>
        </Card>
      </Pressable>
    ));
  }

  return (
    <Sheet visible onClose={onClose}>
      <Text variant="heading" accessibilityRole="header">
        Escolha uma questão
      </Text>
      <Text variant="caption">
        Só questões do catálogo podem ser compartilhadas; as que você criou, não. O gabarito não vai junto.
      </Text>
      <Field label="Buscar questão no catálogo" value={text} onChangeText={setText} maxLength={MAX_CHARS} autoFocus />
      <View style={styles.results}>{body}</View>
      <Button label="Cancelar" variant="ghost" onPress={onClose} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  results: { gap: tokens.space.sm },
  card: { gap: tokens.space.xs, minHeight: tokens.touch.button },
});
