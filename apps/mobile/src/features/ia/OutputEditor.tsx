import { useState } from "react";
import { StyleSheet, View } from "react-native";

import type { LessonCard, LessonItem, LessonOutput } from "@/api/types";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { Chip } from "@/ui/Chip";
import { ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { ITEM_SECTIONS, MAX_BACK_CHARS, MAX_FRONT_CHARS, MAX_ITEM_CHARS, outputIssue } from "./lessonOutput";

type Props = {
  output: LessonOutput;
  saving: boolean;
  /** Erro do último envio: o que foi digitado continua aqui. */
  error: string | null;
  onSave: (output: LessonOutput) => void;
  onCancel: () => void;
};

const replaceAt = <T,>(list: T[], index: number, value: T): T[] => list.map((x, i) => (i === index ? value : x));
const removeAt = <T,>(list: T[], index: number): T[] => list.filter((_, i) => i !== index);

/**
 * Corrige o resumo antes de salvar: texto de cada item, remover itens e marcar ou desmarcar "verificar".
 * Quem decide `needs_review` é o aluno, que acabou de conferir; os trechos citados ficam como estão. O envio
 * troca o resumo inteiro (`PATCH`). Campo em branco ou grande demais bloqueia o envio com o motivo à vista.
 */
export function OutputEditor({ output, saving, error, onSave, onCancel }: Props) {
  const [draft, setDraft] = useState<LessonOutput>(output);
  const issue = outputIssue(draft);
  return (
    <View style={styles.wrap}>
      <Text variant="heading">Editando o resumo</Text>
      <Text variant="caption">
        Corrija o texto e tire a marca de verificação dos itens que você conferiu. A transcrição não muda.
      </Text>

      <Text variant="label">Resumo</Text>
      <ItemEditor
        label="Texto do resumo"
        item={draft.summary}
        onChange={(summary) => setDraft({ ...draft, summary })}
      />

      {ITEM_SECTIONS.map(({ key, title }) =>
        draft[key].length === 0 ? null : (
          <View key={key} style={styles.wrap}>
            <Text variant="label">{title}</Text>
            {draft[key].map((item, i) => (
              <ItemEditor
                key={i}
                label={`${title}, item ${i + 1}`}
                item={item}
                onChange={(next) => setDraft({ ...draft, [key]: replaceAt(draft[key], i, next) })}
                onRemove={() => setDraft({ ...draft, [key]: removeAt(draft[key], i) })}
              />
            ))}
          </View>
        ),
      )}

      {draft.flashcards.length > 0 ? (
        <View style={styles.wrap}>
          <Text variant="label">Flashcards</Text>
          {draft.flashcards.map((card, i) => (
            <CardEditor
              key={i}
              index={i}
              card={card}
              onChange={(next) => setDraft({ ...draft, flashcards: replaceAt(draft.flashcards, i, next) })}
              onRemove={() => setDraft({ ...draft, flashcards: removeAt(draft.flashcards, i) })}
            />
          ))}
        </View>
      ) : null}

      <ErrorText>{issue ?? error}</ErrorText>
      <Button label="Salvar alterações" disabled={issue !== null || saving} onPress={() => onSave(draft)} />
      <Button label="Descartar alterações" variant="ghost" disabled={saving} onPress={onCancel} />
    </View>
  );
}

function ReviewToggle({ label, flagged, onToggle }: { label: string; flagged: boolean; onToggle: () => void }) {
  return (
    <Chip
      label={flagged ? "Verificar: marcado" : "Verificar: já conferi"}
      accessibilityLabel={`${flagged ? "Tirar a marca de verificar de" : "Marcar para verificar"} ${label}`}
      active={flagged}
      onPress={onToggle}
    />
  );
}

function ItemEditor({
  label,
  item,
  onChange,
  onRemove,
}: {
  label: string;
  item: LessonItem;
  onChange: (item: LessonItem) => void;
  onRemove?: () => void;
}) {
  return (
    <Card style={styles.card}>
      <Field label={label} value={item.text} multiline maxLength={MAX_ITEM_CHARS} onChangeText={(text) => onChange({ ...item, text })} />
      <View style={styles.row}>
        <ReviewToggle label={label} flagged={item.needs_review} onToggle={() => onChange({ ...item, needs_review: !item.needs_review })} />
        {onRemove ? <Button label="Remover" variant="ghost" accessibilityLabel={`Remover ${label}`} onPress={onRemove} /> : null}
      </View>
    </Card>
  );
}

function CardEditor({
  index,
  card,
  onChange,
  onRemove,
}: {
  index: number;
  card: LessonCard;
  onChange: (card: LessonCard) => void;
  onRemove: () => void;
}) {
  const label = `cartão ${index + 1}`;
  return (
    <Card style={styles.card}>
      <Field label={`Frente do ${label}`} value={card.front} multiline maxLength={MAX_FRONT_CHARS} onChangeText={(front) => onChange({ ...card, front })} />
      <Field label={`Verso do ${label}`} value={card.back} multiline maxLength={MAX_BACK_CHARS} onChangeText={(back) => onChange({ ...card, back })} />
      <View style={styles.row}>
        <ReviewToggle label={label} flagged={card.needs_review} onToggle={() => onChange({ ...card, needs_review: !card.needs_review })} />
        <Button label="Remover" variant="ghost" accessibilityLabel={`Remover ${label}`} onPress={onRemove} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.sm },
  card: { gap: tokens.space.sm },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: tokens.space.sm },
});
