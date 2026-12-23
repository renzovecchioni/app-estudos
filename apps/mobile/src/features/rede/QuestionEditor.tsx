import { Check } from "lucide-react-native";
import { Pressable, StyleSheet, View } from "react-native";

import { Button } from "@/ui/Button";
import { Chip } from "@/ui/Chip";
import { Field } from "@/ui/Field";
import { Text } from "@/ui/Text";
import { useTheme, useThemedStyles, type Colors } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { MAX_CHOICE, MAX_CHOICES, MIN_CHOICES, letter, type QuestionDraft } from "./composer";

type Props = { value: QuestionDraft; onChange: (next: QuestionDraft) => void };

/** Enunciado, 2 a 6 alternativas com uma correta (ou sem alternativas: só discussão) e explicação. */
export function QuestionEditor({ value, onChange }: Props) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { choices, correct } = value;
  const set = (patch: Partial<QuestionDraft>) => onChange({ ...value, ...patch });

  function editChoice(index: number, text: string) {
    set({ choices: choices.map((c, i) => (i === index ? text : c)) });
  }

  function removeChoice(index: number) {
    // A marca acompanha a alternativa: remover a marcada a desmarca; as de baixo sobem uma posição.
    const next = correct === null || correct === index ? null : correct > index ? correct - 1 : correct;
    set({ choices: choices.filter((_, i) => i !== index), correct: next });
  }

  return (
    <View style={styles.wrap}>
      <Field label="Enunciado" value={value.statement} onChangeText={(statement) => set({ statement })} multiline />
      <View style={styles.row}>
        <Chip label="Com alternativas" active={value.withChoices} onPress={() => set({ withChoices: true })} />
        <Chip label="Sem alternativas" active={!value.withChoices} onPress={() => set({ withChoices: false })} />
      </View>
      {!value.withChoices ? (
        <Text variant="caption">Sem alternativas, a questão fica só para discussão nos comentários.</Text>
      ) : (
        <>
          {choices.map((choice, i) => {
            const mark = correct === i;
            return (
              <View key={i} style={styles.choice}>
                <Field
                  label={`Alternativa ${letter(i)}`}
                  value={choice}
                  onChangeText={(text) => editChoice(i, text)}
                  maxLength={MAX_CHOICE}
                />
                <View style={styles.row}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={mark ? `Alternativa ${letter(i)} é a correta` : `Marcar alternativa ${letter(i)} como correta`}
                    accessibilityState={{ selected: mark }}
                    onPress={() => set({ correct: i })}
                    style={[styles.action, mark && styles.marked]}
                  >
                    {mark ? <Check size={18} color={colors.inverse} strokeWidth={3} /> : null}
                    <Text variant="label" style={mark ? styles.markedLabel : undefined}>
                      {mark ? "Correta" : "Marcar como correta"}
                    </Text>
                  </Pressable>
                  {choices.length > MIN_CHOICES ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Remover alternativa ${letter(i)}`}
                      onPress={() => removeChoice(i)}
                      style={styles.action}
                    >
                      <Text variant="label">Remover</Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
            );
          })}
          <Button
            label="Adicionar alternativa"
            variant="ghost"
            disabled={choices.length >= MAX_CHOICES}
            onPress={() => set({ choices: [...choices, ""] })}
          />
          {choices.length >= MAX_CHOICES ? <Text variant="caption">{`Máximo de ${MAX_CHOICES} alternativas`}</Text> : null}
        </>
      )}
      <Field
        label="Explicação (opcional)"
        value={value.explanation}
        onChangeText={(explanation) => set({ explanation })}
        multiline
      />
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    wrap: { gap: tokens.space.md },
    row: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
    choice: { gap: tokens.space.sm },
    action: {
      minHeight: tokens.touch.min,
      flexDirection: "row",
      alignItems: "center",
      gap: tokens.space.xs,
      paddingHorizontal: tokens.space.md,
      borderRadius: tokens.radius.pill,
      backgroundColor: c.surface,
    },
    marked: { backgroundColor: c.ink },
    markedLabel: { color: c.inverse },
  });
