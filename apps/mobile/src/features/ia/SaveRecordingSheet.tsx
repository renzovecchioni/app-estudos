import { useEffect, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";

import { useSaveRecording } from "@/api/ai";
import { useSubjectCards } from "@/api/learn";
import type { LessonOutput, RecordingPart } from "@/api/types";
import { plural } from "@/lib/format";
import { Button } from "@/ui/Button";
import { Chip } from "@/ui/Chip";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { AI_PARTS, hasContent, PART_LABEL } from "./lessonOutput";
import { saveErrorText } from "./recordingText";

type Props = {
  visible: boolean;
  onClose: () => void;
  recordingId: string;
  /** `null` na gravação que falhou: só há a transcrição para salvar. */
  output: LessonOutput | null;
  /** A matéria da aula vem primeiro na lista. */
  subjectId: string;
  timezone?: string;
};

/**
 * Folha para levar partes da aula à biblioteca de uma matéria: o aluno escolhe as partes e toca na matéria.
 * Só uma vez por matéria (o servidor responde 409 depois). A transcrição entra como nota sem o selo de IA.
 */
export function SaveRecordingSheet({ visible, onClose, recordingId, output, subjectId, timezone }: Props) {
  const { colors } = useTheme();
  const cards = useSubjectCards();
  const save = useSaveRecording();
  const { reset } = save;
  const aiParts: RecordingPart[] = output ? AI_PARTS.filter((p) => hasContent(output, p)) : [];
  const options: RecordingPart[] = [...aiParts, "transcript"];
  const [parts, setParts] = useState<RecordingPart[]>(output ? aiParts : ["transcript"]);

  useEffect(() => {
    if (!visible) reset();
  }, [visible, reset]);

  const toggle = (part: RecordingPart) =>
    setParts((now) => (now.includes(part) ? now.filter((p) => p !== part) : [...now, part]));
  const subjects = [...(cards.data ?? [])].sort((a, b) => Number(b.subject_id === subjectId) - Number(a.subject_id === subjectId));
  const savedIn = save.isSuccess ? cards.data?.find((c) => c.subject_id === save.variables?.subject_id)?.name : undefined;
  const ordered = options.filter((p) => parts.includes(p));

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <Pressable accessibilityLabel="Fechar" style={styles.backdrop} onPress={onClose} />
        <View style={[styles.sheet, { backgroundColor: colors.background }]}>
          <Text variant="heading">{output ? "Salvar na matéria" : "Salvar transcrição na matéria"}</Text>
          <Text variant="caption">
            {output
              ? "Escolha o que levar para a biblioteca. Itens marcados para verificar vão com a marca [conferir]. A "
              : "Escolha a matéria. A "}
            transcrição é salva como nota, sem o selo de IA, porque é o texto do áudio.
          </Text>
          {output ? (
            <View style={styles.chips}>
              {options.map((part) => (
                <Chip
                  key={part}
                  label={`${parts.includes(part) ? "✓ " : ""}${PART_LABEL[part]}`}
                  accessibilityLabel={`Parte ${PART_LABEL[part]}`}
                  active={parts.includes(part)}
                  onPress={() => toggle(part)}
                />
              ))}
            </View>
          ) : null}
          {ordered.length === 0 ? <Text variant="caption">Escolha ao menos uma parte.</Text> : null}
          <ScrollView contentContainerStyle={styles.list}>
            {cards.isError ? <ErrorState onRetry={() => cards.refetch()} /> : null}
            {cards.data?.length === 0 ? (
              <Text tone="muted">Você ainda não tem matérias. Adicione uma matéria na aba Aprender para salvar aqui.</Text>
            ) : null}
            {subjects.map((c) => (
              <Button
                key={c.subject_id}
                label={c.name}
                variant="ghost"
                accessibilityLabel={`Salvar em ${c.name}`}
                disabled={save.isPending || ordered.length === 0}
                onPress={() => save.mutate({ recordingId, subject_id: c.subject_id, parts: ordered })}
              />
            ))}
          </ScrollView>
          {savedIn ? (
            <Text variant="label" accessibilityLiveRegion="polite">
              {`Salvo em ${savedIn}: ${plural(save.data?.materials.length ?? 0, "nota", "notas")}${output ? ` e ${plural(save.data?.flashcards ?? 0, "flashcard", "flashcards")}` : ""}.`}
            </Text>
          ) : null}
          <ErrorText>{save.isError ? saveErrorText(save.error, timezone) : null}</ErrorText>
          <Button label="Fechar" onPress={onClose} />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: "flex-end" },
  backdrop: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "rgba(0,0,0,0.4)" },
  sheet: {
    maxHeight: "85%",
    gap: tokens.space.md,
    padding: tokens.space.lg,
    borderTopLeftRadius: tokens.radius.card,
    borderTopRightRadius: tokens.radius.card,
  },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
  list: { gap: tokens.space.sm },
});
