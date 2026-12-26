import { useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { aiErrorMessage, useEditOutput } from "@/api/ai";
import type { RecordingOutput } from "@/api/types";
import { AiBadge } from "@/features/ia/AiBadge";
import { reviewCount, toLessonOutput } from "@/features/ia/lessonOutput";
import { OutputEditor } from "@/features/ia/OutputEditor";
import { OutputView } from "@/features/ia/OutputView";
import { createFromRecordingHref } from "@/features/ia/routes";
import { SaveRecordingSheet } from "@/features/ia/SaveRecordingSheet";
import { TranscriptView } from "@/features/ia/TranscriptView";
import { plural } from "@/lib/format";
import { Button } from "@/ui/Button";
import { Text } from "@/ui/Text";
import { SegmentedControl } from "@/ui/SegmentedControl";
import { tokens } from "@/ui/tokens";

const DISCLAIMER =
  "A IA pode errar. Confira o resumo com a transcrição e com o áudio da aula, principalmente os itens marcados para verificar.";

type Tab = "summary" | "transcript";
type Props = { id: string; subjectId: string; output: RecordingOutput; timezone?: string };

/** A gravação pronta: resumo para conferir e editar, transcrição, salvar na matéria e criar material. */
export function RecordingReady({ id, subjectId, output, timezone }: Props) {
  const router = useRouter();
  const edit = useEditOutput(id);
  const [tab, setTab] = useState<Tab>("summary");
  const [cited, setCited] = useState<number[]>([]);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);

  const lesson = toLessonOutput(output);
  const toReview = reviewCount(lesson);
  const editError = edit.isError ? aiErrorMessage(edit.error, { timezone }).text : null;
  const openSegments = (refs: number[]) => {
    setCited(refs);
    setTab("transcript");
  };

  return (
    <View style={styles.wrap}>
      <AiBadge />
      <Text variant="caption">{DISCLAIMER}</Text>
      {output.truncated ? (
        <Text variant="label" accessibilityRole="alert">
          A aula é longa: o resumo cobre só a parte inicial dela. A transcrição está inteira.
        </Text>
      ) : null}
      {toReview > 0 ? (
        <Text variant="label">{`${plural(toReview, "item para verificar", "itens para verificar")}`}</Text>
      ) : null}

      {editing ? (
        <OutputEditor
          output={lesson}
          saving={edit.isPending}
          error={editError}
          onSave={(next) => edit.mutate(next, { onSuccess: () => setEditing(false) })}
          onCancel={() => {
            edit.reset();
            setEditing(false);
          }}
        />
      ) : (
        <>
          <View style={styles.actions}>
            <Button label="Editar resumo" variant="ghost" onPress={() => setEditing(true)} />
            <Button label="Salvar na matéria" onPress={() => setSaving(true)} />
            <Button label="Criar material a partir desta aula" variant="ghost" onPress={() => router.push(createFromRecordingHref(id))} />
          </View>
          <SegmentedControl<Tab>
            options={[
              { value: "summary", label: "Resumo" },
              { value: "transcript", label: "Transcrição" },
            ]}
            value={tab}
            onChange={setTab}
          />
          {tab === "summary" ? (
            <OutputView output={output} onOpenSegments={openSegments} />
          ) : (
            <TranscriptView recordingId={id} cited={cited} onClearCited={() => setCited([])} timezone={timezone} />
          )}
        </>
      )}
      <SaveRecordingSheet
        visible={saving}
        onClose={() => setSaving(false)}
        recordingId={id}
        output={lesson}
        subjectId={subjectId}
        timezone={timezone}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.md },
  actions: { gap: tokens.space.sm },
});
