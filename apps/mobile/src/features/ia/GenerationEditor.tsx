import { useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";

import type { GenerationKind } from "@/api/types";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { Chip } from "@/ui/Chip";
import { ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import {
  LIMITS,
  choiceLetter,
  draftIssue,
  fromDraft,
  toDraft,
  type CardView,
  type Draft,
  type ExerciseView,
  type MindmapNodeView,
} from "./generation";

type Props = {
  kind: GenerationKind;
  result: unknown;
  saving: boolean;
  /** Erro do último envio (o servidor recusou ou a rede caiu): o que foi digitado continua aqui. */
  error: string | null;
  onSave: (result: Record<string, unknown>) => void;
  onCancel: () => void;
};

const replaceAt = <T,>(list: T[], index: number, value: T): T[] => list.map((x, i) => (i === index ? value : x));
const removeAt = <T,>(list: T[], index: number): T[] => list.filter((_, i) => i !== index);

/**
 * Edita o rascunho pronto antes de salvar. Tudo é campo de texto puro; não dá para criar nem trocar de
 * tipo, só corrigir e remover. Campo em branco ou grande demais bloqueia o envio com o motivo à vista
 * (o servidor aplica os mesmos tetos). O envio troca o resultado inteiro (`PATCH`).
 */
export function GenerationEditor({ kind, result, saving, error, onSave, onCancel }: Props) {
  const [draft, setDraft] = useState<Draft | null>(() => toDraft(kind, result));
  if (!draft) return null;
  const issue = draftIssue(draft);
  return (
    <View style={styles.wrap}>
      <Text variant="heading">Editando o rascunho</Text>
      <DraftFields draft={draft} onChange={setDraft} />
      <ErrorText>{issue ?? error}</ErrorText>
      <Button
        label="Salvar alterações"
        disabled={issue !== null || saving}
        onPress={() => onSave(fromDraft(kind, draft))}
      />
      <Button label="Descartar alterações" variant="ghost" disabled={saving} onPress={onCancel} />
    </View>
  );
}

function DraftFields({ draft, onChange }: { draft: Draft; onChange: (draft: Draft) => void }) {
  switch (draft.kind) {
    case "document": {
      const d = draft.value;
      const set = (patch: Partial<typeof d>) => onChange({ kind: "document", value: { ...d, ...patch } });
      return (
        <View style={styles.wrap}>
          <Field label="Título" value={d.title} maxLength={LIMITS.title} onChangeText={(title) => set({ title })} />
          {d.sections.map((s, i) => (
            <Card key={i} style={styles.card}>
              <Field
                label={`Título da seção ${i + 1}`}
                value={s.heading}
                maxLength={LIMITS.heading}
                onChangeText={(heading) => set({ sections: replaceAt(d.sections, i, { ...s, heading }) })}
              />
              <Field
                label={`Texto da seção ${i + 1}`}
                value={s.text}
                multiline
                maxLength={LIMITS.paragraph}
                onChangeText={(text) => set({ sections: replaceAt(d.sections, i, { ...s, text }) })}
              />
              <Button
                label={`Remover seção ${i + 1}`}
                variant="ghost"
                disabled={d.sections.length === 1}
                onPress={() => set({ sections: removeAt(d.sections, i) })}
              />
            </Card>
          ))}
          {d.checklist.map((item, i) => (
            <Field
              key={i}
              label={`Item ${i + 1} da lista de conferência`}
              value={item}
              multiline
              maxLength={LIMITS.checklist}
              onChangeText={(text) => set({ checklist: replaceAt(d.checklist, i, text) })}
            />
          ))}
        </View>
      );
    }
    case "cards": {
      const cards = draft.value;
      const set = (index: number, card: CardView) => onChange({ kind: "cards", value: replaceAt(cards, index, card) });
      return (
        <View style={styles.wrap}>
          {cards.map((card, i) => (
            <Card key={i} style={styles.card}>
              <Field label={`Frente do cartão ${i + 1}`} value={card.front} multiline maxLength={LIMITS.front} onChangeText={(front) => set(i, { ...card, front })} />
              <Field label={`Verso do cartão ${i + 1}`} value={card.back} multiline maxLength={LIMITS.back} onChangeText={(back) => set(i, { ...card, back })} />
              <Button
                label={`Remover cartão ${i + 1}`}
                variant="ghost"
                disabled={cards.length === 1}
                onPress={() => onChange({ kind: "cards", value: removeAt(cards, i) })}
              />
            </Card>
          ))}
        </View>
      );
    }
    case "items": {
      const items = draft.value;
      const set = (index: number, item: ExerciseView) => onChange({ kind: "items", value: replaceAt(items, index, item) });
      return (
        <View style={styles.wrap}>
          {items.map((item, i) => (
            <Card key={i} style={styles.card}>
              <Field label={`Enunciado da questão ${i + 1}`} value={item.statement} multiline maxLength={LIMITS.statement} onChangeText={(statement) => set(i, { ...item, statement })} />
              {item.choices.map((choice, j) => (
                <View key={j} style={styles.choice}>
                  <Field
                    label={`Alternativa ${choiceLetter(j)} da questão ${i + 1}`}
                    value={choice}
                    multiline
                    maxLength={LIMITS.choice}
                    onChangeText={(text) => set(i, { ...item, choices: replaceAt(item.choices, j, text) })}
                  />
                  <Chip
                    label={item.answerIndex === j ? "✓ Correta" : "Correta?"}
                    accessibilityLabel={`Marcar ${choiceLetter(j)} como correta na questão ${i + 1}`}
                    active={item.answerIndex === j}
                    onPress={() => set(i, { ...item, answerIndex: j })}
                  />
                </View>
              ))}
              <Field label={`Explicação da questão ${i + 1}`} value={item.explanation} multiline maxLength={LIMITS.explanation} onChangeText={(explanation) => set(i, { ...item, explanation })} />
              <Button
                label={`Remover questão ${i + 1}`}
                variant="ghost"
                disabled={items.length === 1}
                onPress={() => onChange({ kind: "items", value: removeAt(items, i) })}
              />
            </Card>
          ))}
        </View>
      );
    }
    case "mindmap":
      return (
        <View style={styles.wrap}>
          <Text variant="caption">Renomeie os nós. A estrutura do mapa não muda.</Text>
          <NodeEditor node={draft.value} depth={0} onChange={(value) => onChange({ kind: "mindmap", value })} />
        </View>
      );
  }
}

/** Um campo por nó, recuado pelo nível. O rótulo de acessibilidade é o texto atual do nó. */
function NodeEditor({ node, depth, onChange }: { node: MindmapNodeView; depth: number; onChange: (node: MindmapNodeView) => void }) {
  const { colors } = useTheme();
  return (
    <View style={{ marginLeft: Math.min(depth, 6) * tokens.space.md, gap: tokens.space.sm }}>
      <TextInput
        accessibilityLabel={`Nó ${node.label.trim() || "sem nome"}`}
        value={node.label}
        maxLength={LIMITS.label}
        onChangeText={(label) => onChange({ ...node, label })}
        placeholderTextColor={colors.muted}
        style={[styles.node, { backgroundColor: colors.surface, color: colors.ink }]}
      />
      {node.children.map((child, i) => (
        <NodeEditor
          key={i}
          node={child}
          depth={depth + 1}
          onChange={(next) => onChange({ ...node, children: replaceAt(node.children, i, next) })}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.md },
  card: { gap: tokens.space.sm },
  choice: { gap: tokens.space.xs },
  node: {
    minHeight: tokens.touch.min,
    borderRadius: tokens.radius.option,
    paddingHorizontal: tokens.space.md,
    fontFamily: tokens.font.body,
    fontSize: 16,
  },
});
