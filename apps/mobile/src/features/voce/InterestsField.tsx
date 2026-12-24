import { X } from "lucide-react-native";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { MAX_INTERESTS, addInterest } from "./interests";

type Props = { value: string[]; onChange: (next: string[]) => void };

/** Até 5 interesses curtos: cada um entra pelo botão e sai pelo X. As regras repetem as do servidor. */
export function InterestsField({ value, onChange }: Props) {
  const { colors } = useTheme();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  function add() {
    if (text.trim() === "") return;
    const result = addInterest(value, text);
    if (result.error !== undefined) return setError(result.error);
    setError(null);
    setText("");
    onChange(result.list);
  }

  return (
    <View style={styles.box}>
      <Text variant="label">Interesses</Text>
      <Text variant="caption">{`${value.length}/${MAX_INTERESTS} interesses`}</Text>
      <View style={styles.chips}>
        {value.map((interest) => (
          <View key={interest} style={[styles.chip, { backgroundColor: colors.surface }]}>
            <Text variant="label">{interest}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Remover interesse ${interest}`}
              hitSlop={8}
              onPress={() => {
                setError(null);
                onChange(value.filter((item) => item !== interest));
              }}
            >
              <X size={16} color={colors.ink} />
            </Pressable>
          </View>
        ))}
      </View>
      <Field label="Novo interesse" value={text} onChangeText={setText} />
      <ErrorText>{error}</ErrorText>
      <Button label="Adicionar interesse" variant="ghost" onPress={add} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: tokens.space.sm },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: tokens.space.sm,
    minHeight: tokens.touch.min,
    paddingHorizontal: tokens.space.md,
    borderRadius: tokens.radius.pill,
  },
});
