import { StyleSheet, View } from "react-native";

import type { RecordingNote } from "@/api/types";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { Field } from "@/ui/Field";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { formatElapsed, MAX_NOTES, NOTE_MAX_CHARS } from "./recording";

type Props = {
  notes: RecordingNote[];
  draft: string;
  onDraft: (text: string) => void;
  onAdd: () => void;
  onRemove: (index: number) => void;
  /** Durante o envio as notas já foram para o servidor: só leitura. */
  disabled: boolean;
};

/** Notas curtas durante a aula, cada uma com o instante da gravação. Texto puro. */
export function NotesInput({ notes, draft, onDraft, onAdd, onRemove, disabled }: Props) {
  const full = notes.length >= MAX_NOTES;
  return (
    <View style={styles.wrap}>
      <Text variant="heading" accessibilityRole="header">
        Notas da aula
      </Text>
      {disabled ? null : (
        <>
          <Field
            label="Nota da aula"
            value={draft}
            onChangeText={onDraft}
            maxLength={NOTE_MAX_CHARS}
            placeholder="Ex.: isto cai na prova"
          />
          <Text variant="caption">
            {full ? `Você chegou a ${MAX_NOTES} notas, o máximo por aula.` : `${draft.length} de ${NOTE_MAX_CHARS} caracteres`}
          </Text>
          <Button label="Adicionar nota" variant="ghost" disabled={full || draft.trim() === ""} onPress={onAdd} />
        </>
      )}
      {notes.map((note, i) => (
        <Card key={`${note.t_ms}-${i}`} style={styles.note}>
          <Text variant="caption">{formatElapsed(note.t_ms)}</Text>
          <Text>{note.text}</Text>
          {disabled ? null : (
            <Button label="Remover" variant="ghost" accessibilityLabel={`Remover nota: ${note.text}`} onPress={() => onRemove(i)} />
          )}
        </Card>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({ wrap: { gap: tokens.space.sm }, note: { gap: tokens.space.xs } });
