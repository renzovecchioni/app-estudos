import { useState } from "react";
import { StyleSheet, View } from "react-native";

import {
  aiErrorMessage,
  DEFAULT_PREFERENCES,
  usePreferences,
  useResetPreferences,
  useSavePreferences,
} from "@/api/ai";
import type { AiPreferences, EducationLevel, LearningStyle } from "@/api/types";
import { BackToHub } from "@/features/ia/BackToHub";
import { StylePicker } from "@/features/ia/StylePicker";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { Chip } from "@/ui/Chip";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

const NOTES_MAX = 300;
const LEVELS: { value: EducationLevel; label: string }[] = [
  { value: "fundamental", label: "Fundamental" },
  { value: "medio", label: "Médio" },
  { value: "superior", label: "Superior" },
];

export default function PreferenciasScreen() {
  const prefs = usePreferences();
  if (prefs.isError)
    return (
      <Screen>
        <BackToHub />
        <Text variant="title">Preferências de aprendizado</Text>
        <ErrorState message={aiErrorMessage(prefs.error).text} onRetry={() => prefs.refetch()} />
      </Screen>
    );
  if (!prefs.data)
    return (
      <Screen>
        <BackToHub />
        <Text variant="title">Preferências de aprendizado</Text>
        <Text>Carregando…</Text>
      </Screen>
    );
  return <Form initial={prefs.data} />;
}

function Form({ initial }: { initial: AiPreferences }) {
  const save = useSavePreferences();
  const reset = useResetPreferences();
  const [styles_, setStyles] = useState<LearningStyle[]>(initial.styles);
  const [level, setLevel] = useState<EducationLevel | null>(initial.education_level);
  const [notes, setNotes] = useState(initial.notes ?? "");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const edit = <T,>(set: (v: T) => void) => (v: T) => {
    setMessage(null);
    setError(null);
    set(v);
  };

  async function onSave() {
    setMessage(null);
    setError(null);
    try {
      await save.mutateAsync({ styles: styles_, education_level: level, notes: notes.trim() || null });
      setMessage("Preferências salvas.");
    } catch (e) {
      setError(aiErrorMessage(e).text);
    }
  }

  async function onReset() {
    setMessage(null);
    setError(null);
    try {
      await reset.mutateAsync();
      setStyles(DEFAULT_PREFERENCES.styles);
      setLevel(DEFAULT_PREFERENCES.education_level);
      setNotes("");
      setMessage("Preferências redefinidas.");
    } catch (e) {
      setError(aiErrorMessage(e).text);
    }
  }

  return (
    <Screen scroll>
      <BackToHub />
      <Text variant="title">Preferências de aprendizado</Text>
      <Text variant="caption">
        Você declara o que prefere; o app não adivinha seu estilo. Suas preferências são enviadas ao provedor
        de IA junto com suas perguntas, para a resposta vir do seu jeito.
      </Text>

      <Card style={styles.card}>
        <Text variant="heading">Como você gosta de estudar</Text>
        <StylePicker value={styles_} onChange={edit(setStyles)} />
      </Card>

      <Card style={styles.card}>
        <Text variant="heading">Seu nível</Text>
        <View style={styles.chips}>
          {LEVELS.map(({ value, label }) => (
            <Chip
              key={value}
              label={level === value ? `✓ ${label}` : label}
              accessibilityLabel={label}
              active={level === value}
              onPress={() => edit(setLevel)(level === value ? null : value)}
            />
          ))}
        </View>
      </Card>

      <Card style={styles.card}>
        <Field
          label="Observações para a IA"
          value={notes}
          onChangeText={(text) => edit(setNotes)(text.slice(0, NOTES_MAX))}
          maxLength={NOTES_MAX}
          multiline
        />
        <Text variant="caption">{`${notes.length}/${NOTES_MAX}`}</Text>
      </Card>

      <ErrorText>{error}</ErrorText>
      {message ? <Text accessibilityRole="alert">{message}</Text> : null}
      <Button label="Salvar preferências" onPress={() => void onSave()} disabled={save.isPending} />
      <Button label="Redefinir" variant="ghost" onPress={() => void onReset()} disabled={reset.isPending} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { gap: tokens.space.md },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
});
