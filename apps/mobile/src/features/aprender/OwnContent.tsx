import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { useTopics } from "@/api/hooks";
import { useCreateQuestion, useCreateTopic } from "@/api/learn";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { Chip } from "@/ui/Chip";
import { ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

const MIN_CHOICES = 2;
const MAX_CHOICES = 6;

/** Assuntos e questões próprios de uma matéria criada pelo aluno ("Outros"). */
export function OwnContent({ subjectId }: { subjectId: string }) {
  const topics = useTopics(subjectId);
  const createTopic = useCreateTopic(subjectId);
  const createQuestion = useCreateQuestion(subjectId);

  const [topicName, setTopicName] = useState("");
  const [topicError, setTopicError] = useState<string | null>(null);

  const [topicId, setTopicId] = useState<string | null>(null);
  const [statement, setStatement] = useState("");
  const [choices, setChoices] = useState<string[]>(["", ""]);
  const [correct, setCorrect] = useState<number | null>(null);
  const [shortSolution, setShortSolution] = useState("");
  const [stepSolution, setStepSolution] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function addTopic() {
    setTopicError(null);
    const name = topicName.trim();
    if (!name) return setTopicError("Digite o nome do assunto.");
    try {
      const topic = await createTopic.mutateAsync(name);
      setTopicName("");
      setTopicId(topic.id);
    } catch {
      setTopicError("Não foi possível adicionar o assunto. Tente de novo.");
    }
  }

  function removeChoice(index: number) {
    setChoices((c) => c.filter((_, i) => i !== index));
    // A marcação acompanha a alternativa: remover a marcada a desmarca.
    setCorrect((c) => (c === null || c === index ? null : c > index ? c - 1 : c));
  }

  async function submit() {
    setDone(false);
    setError(null);
    const cleaned = choices.map((c) => c.trim());
    const filled = cleaned.filter(Boolean);
    if (!topicId) return setError("Escolha o assunto da questão.");
    if (!statement.trim()) return setError("Escreva o enunciado.");
    if (filled.length < MIN_CHOICES) return setError("Preencha pelo menos 2 alternativas.");
    if (correct === null || !cleaned[correct]) return setError("Marque a alternativa correta.");
    if (!shortSolution.trim()) return setError("Escreva a solução curta.");
    try {
      await createQuestion.mutateAsync({
        topic_id: topicId,
        statement: statement.trim(),
        choices: filled,
        correct_answer: cleaned[correct],
        short_solution: shortSolution.trim(),
        step_solution: stepSolution.trim() || null,
      });
      setStatement("");
      setChoices(["", ""]);
      setCorrect(null);
      setShortSolution("");
      setStepSolution("");
      setDone(true);
    } catch {
      setError("Não foi possível salvar a questão. Confira os campos e tente de novo.");
    }
  }

  const list = topics.data ?? [];
  return (
    <View style={styles.wrap}>
      <Text variant="heading">Meu conteúdo</Text>
      {topics.data && list.length === 0 ? (
        <Text tone="muted">Adicione um assunto e suas questões para começar.</Text>
      ) : null}

      <Card style={styles.card}>
        <Field label="Novo assunto" value={topicName} onChangeText={setTopicName} maxLength={120} />
        <ErrorText>{topicError}</ErrorText>
        <Button
          label="Adicionar assunto"
          variant="ghost"
          disabled={createTopic.isPending}
          onPress={addTopic}
        />
      </Card>

      {list.length > 0 ? (
        <Card style={styles.card}>
          <Text variant="heading">Nova questão</Text>
          <Text variant="label">Assunto</Text>
          <View style={styles.chips}>
            {list.map((t) => (
              <Chip
                key={t.id}
                label={t.name}
                accessibilityLabel={`Assunto da questão: ${t.name}`}
                active={t.id === topicId}
                onPress={() => setTopicId(t.id)}
              />
            ))}
          </View>
          <Field label="Enunciado" value={statement} onChangeText={setStatement} multiline />
          {choices.map((choice, i) => (
            <View key={i} style={styles.choice}>
              <Field
                label={`Alternativa ${i + 1}`}
                value={choice}
                onChangeText={(v) => setChoices((c) => c.map((x, j) => (j === i ? v : x)))}
                maxLength={500}
              />
              <View style={styles.chips}>
                <Chip
                  label="Correta"
                  accessibilityLabel={`Marcar alternativa ${i + 1} como correta`}
                  active={correct === i}
                  onPress={() => setCorrect(i)}
                />
                {choices.length > MIN_CHOICES ? (
                  <Button
                    label="Remover"
                    variant="ghost"
                    accessibilityLabel={`Remover alternativa ${i + 1}`}
                    onPress={() => removeChoice(i)}
                  />
                ) : null}
              </View>
            </View>
          ))}
          {choices.length < MAX_CHOICES ? (
            <Button
              label="Adicionar alternativa"
              variant="ghost"
              onPress={() => setChoices((c) => [...c, ""])}
            />
          ) : null}
          <Field label="Solução curta" value={shortSolution} onChangeText={setShortSolution} multiline />
          <Field
            label="Passo a passo (opcional)"
            value={stepSolution}
            onChangeText={setStepSolution}
            multiline
          />
          <ErrorText>{error}</ErrorText>
          {done ? <Text tone="muted">Questão salva.</Text> : null}
          <Button label="Salvar questão" disabled={createQuestion.isPending} onPress={submit} />
        </Card>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.md },
  card: { gap: tokens.space.sm },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm, alignItems: "center" },
  choice: { gap: tokens.space.xs },
});
