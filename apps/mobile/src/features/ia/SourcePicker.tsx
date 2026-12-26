import { StyleSheet, View } from "react-native";

import { useRecording } from "@/api/ai";
import { ApiError } from "@/api/client";
import { useMaterials } from "@/api/materials";
import { useTopics } from "@/api/hooks";
import { formatInt } from "@/lib/format";
import { Chip } from "@/ui/Chip";
import { ErrorState } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { FREE_TEXT_MAX, MAX_SOURCE_MATERIALS, textChars, type CreateForm, type SourceType } from "./generation";

const SOURCES: { type: SourceType; label: string }[] = [
  { type: "material", label: "Material da matéria" },
  { type: "text", label: "Texto colado" },
  { type: "topic", label: "Assunto" },
];
const RECORDING_SOURCE = { type: "recording", label: "Aula gravada" } as const;

type Props = { form: CreateForm; onChange: (patch: Partial<CreateForm>) => void };

/**
 * A fonte do material: exatamente uma entre um material da matéria (notas e PDFs, até 3), um texto
 * colado (até 6.000 caracteres) ou um assunto. Escolher outra tira a anterior do pedido.
 */
export function SourcePicker({ form, onChange }: Props) {
  const subjectId = form.subjectId ?? "";
  return (
    <View style={styles.wrap}>
      <View style={styles.chips}>
        {(form.recordingId === null ? SOURCES : [RECORDING_SOURCE, ...SOURCES]).map((s) => (
          <Chip key={s.type} label={s.label} active={form.source === s.type} onPress={() => onChange({ source: s.type })} />
        ))}
      </View>
      {form.source === "material" ? (
        <MaterialChoice subjectId={subjectId} selected={form.materialIds} onChange={(materialIds) => onChange({ materialIds })} />
      ) : null}
      {form.source === "text" ? <TextChoice text={form.text} onChange={(text) => onChange({ text })} /> : null}
      {form.source === "recording" && form.recordingId ? <RecordingChoice recordingId={form.recordingId} /> : null}
      {form.source === "topic" ? (
        <TopicChoice subjectId={subjectId} selected={form.topicId} onChange={(topicId) => onChange({ topicId })} />
      ) : null}
    </View>
  );
}

function MaterialChoice({ subjectId, selected, onChange }: { subjectId: string; selected: string[]; onChange: (ids: string[]) => void }) {
  const materials = useMaterials(subjectId);
  // Só nota e PDF com arquivo têm texto para a IA ler; link, imagem e o que a IA já gerou ficam de fora.
  const options = (materials.data ?? []).filter((m) => m.kind === "note" || (m.kind === "pdf" && m.file_id !== null));
  const full = selected.length >= MAX_SOURCE_MATERIALS;
  const toggle = (id: string) => onChange(selected.includes(id) ? selected.filter((x) => x !== id) : full ? selected : [...selected, id]);
  if (materials.isError) return <ErrorState onRetry={() => materials.refetch()} />;
  if (materials.isPending) return <Text variant="caption">Carregando materiais…</Text>;
  if (options.length === 0) return <Text variant="caption">Esta matéria ainda não tem notas nem PDFs na biblioteca.</Text>;
  return (
    <View style={styles.wrap}>
      <View style={styles.chips}>
        {options.map((m) => {
          const on = selected.includes(m.id);
          const name = `${m.title}${m.kind === "pdf" ? " (PDF)" : ""}`;
          return (
            <Chip key={m.id} label={`${on ? "✓ " : ""}${name}`} accessibilityLabel={`Material ${name}`} active={on} disabled={full && !on} onPress={() => toggle(m.id)} />
          );
        })}
      </View>
      <Text variant="caption">{`${selected.length} de ${MAX_SOURCE_MATERIALS} materiais`}</Text>
    </View>
  );
}

function RecordingChoice({ recordingId }: { recordingId: string }) {
  const recording = useRecording(recordingId);
  if (recording.isError && recording.error instanceof ApiError && recording.error.status === 404)
    return <Text variant="caption">Esta gravação não está mais disponível. Escolha outra fonte.</Text>;
  if (recording.isError) return <ErrorState onRetry={() => recording.refetch()} />;
  if (!recording.data) return <Text variant="caption">Carregando a aula…</Text>;
  if (recording.data.status !== "ready")
    return <Text variant="caption">Esta aula ainda não está pronta. Volte quando o resumo estiver pronto.</Text>;
  return <Text variant="caption">{`Usa a transcrição da aula “${recording.data.title}”.`}</Text>;
}

function TextChoice({ text, onChange }: { text: string; onChange: (text: string) => void }) {
  const size = textChars(text);
  const over = size > FREE_TEXT_MAX;
  const { colors } = useTheme();
  return (
    <View style={styles.wrap}>
      <Field label="Texto para a IA" value={text} multiline onChangeText={onChange} placeholder="Cole aqui o trecho que a IA deve usar" />
      <Text variant="caption" style={over ? [styles.over, { color: colors.danger }] : undefined}>{`${formatInt(size)} de ${formatInt(FREE_TEXT_MAX)} caracteres`}</Text>
    </View>
  );
}

function TopicChoice({ subjectId, selected, onChange }: { subjectId: string; selected: string | null; onChange: (id: string) => void }) {
  const topics = useTopics(subjectId);
  if (topics.isError) return <ErrorState onRetry={() => topics.refetch()} />;
  if (topics.isPending) return <Text variant="caption">Carregando assuntos…</Text>;
  if (topics.data.length === 0) return <Text variant="caption">Esta matéria ainda não tem assuntos. Escolha um material ou cole um texto.</Text>;
  return (
    <View style={styles.chips}>
      {topics.data.map((t) => (
        <Chip key={t.id} label={t.name} accessibilityLabel={`Assunto ${t.name}`} active={t.id === selected} onPress={() => onChange(t.id)} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.sm },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
  // Estado de erro em texto e em negrito, não só na cor.
  over: { fontWeight: "700" },
});
