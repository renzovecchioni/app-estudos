import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { ApiError } from "@/api/client";
import { useEnrollments, useSubjects } from "@/api/hooks";
import {
  useCreateExam,
  useDeleteExam,
  useExams,
  useUpdateExam,
} from "@/api/productivity";
import type { Exam } from "@/api/types";
import { daysLeftText, isoToBr, parseBrDate } from "@/lib/date";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { Chip } from "@/ui/Chip";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Screen } from "@/ui/Screen";
import { SegmentedControl } from "@/ui/SegmentedControl";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

type Tab = "upcoming" | "past";

export default function ProvasScreen() {
  const [tab, setTab] = useState<Tab>("upcoming");
  const exams = useExams(tab);
  const enrollments = useEnrollments();
  const subjects = useSubjects();
  const [editing, setEditing] = useState<Exam | null>(null);

  const names = new Map((subjects.data ?? []).map((s) => [s.id, s.name]));
  const enrolled = (enrollments.data ?? []).map((e) => ({
    id: e.subject_id,
    name: names.get(e.subject_id) ?? "Matéria",
  }));

  return (
    <Screen scroll>
      <Text variant="title">Provas</Text>
      <SegmentedControl
        options={[
          { value: "upcoming", label: "Próximas" },
          { value: "past", label: "Anteriores" },
        ]}
        value={tab}
        onChange={setTab}
      />
      {exams.isError ? (
        <ErrorState onRetry={() => exams.refetch()} />
      ) : !exams.data ? (
        <Text>Carregando…</Text>
      ) : exams.data.length === 0 ? (
        <Text variant="body">Nenhuma prova cadastrada.</Text>
      ) : (
        exams.data.map((exam) => (
          <ExamRow key={exam.id} exam={exam} onEdit={() => setEditing(exam)} />
        ))
      )}
      {enrollments.data && enrolled.length === 0 ? (
        <Text variant="caption">Adicione uma matéria na aba Aprender para cadastrar provas.</Text>
      ) : enrolled.length > 0 ? (
        <ExamForm
          key={editing?.id ?? "new"}
          subjects={enrolled}
          editing={editing}
          onDone={() => setEditing(null)}
        />
      ) : null}
    </Screen>
  );
}

function ExamRow({ exam, onEdit }: { exam: Exam; onEdit: () => void }) {
  const remove = useDeleteExam();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setError(null);
    try {
      await remove.mutateAsync(exam.id);
    } catch {
      setConfirming(false);
      setError("Não foi possível remover. Tente de novo.");
    }
  }

  return (
    <Card style={styles.row}>
      <Text variant="heading">{exam.title}</Text>
      <Text variant="label">{exam.subject_name}</Text>
      <Text variant="caption">{`${daysLeftText(exam.days_left)} · ${isoToBr(exam.exam_date)}`}</Text>
      <ErrorText>{error}</ErrorText>
      <View style={styles.actions}>
        <Button label="Editar" accessibilityLabel={`Editar ${exam.title}`} variant="ghost" onPress={onEdit} />
        {confirming ? (
          <Button
            label="Confirmar remoção"
            accessibilityLabel={`Confirmar remoção de ${exam.title}`}
            disabled={remove.isPending}
            onPress={confirm}
          />
        ) : (
          <Button
            label="Remover"
            accessibilityLabel={`Remover ${exam.title}`}
            variant="ghost"
            onPress={() => setConfirming(true)}
          />
        )}
      </View>
    </Card>
  );
}

function ExamForm({
  subjects,
  editing,
  onDone,
}: {
  subjects: { id: string; name: string }[];
  editing: Exam | null;
  onDone: () => void;
}) {
  const create = useCreateExam();
  const update = useUpdateExam();
  const [subjectId, setSubjectId] = useState(editing?.subject_id ?? subjects[0].id);
  const [title, setTitle] = useState(editing?.title ?? "");
  const [date, setDate] = useState(editing ? isoToBr(editing.exam_date) : "");
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setError(null);
    const cleanTitle = title.trim();
    if (!cleanTitle) return setError("Dê um nome à prova.");
    const iso = parseBrDate(date);
    if (iso === null || iso === "invalid") return setError("Data inválida. Use dd/mm/aaaa.");
    try {
      if (editing) await update.mutateAsync({ id: editing.id, title: cleanTitle, exam_date: iso });
      else await create.mutateAsync({ subject_id: subjectId, title: cleanTitle, exam_date: iso });
      setTitle("");
      setDate("");
      onDone();
    } catch (e) {
      if (e instanceof ApiError && e.network) setError("Sem conexão com o servidor. Tente de novo.");
      else if (e instanceof ApiError && e.status === 409) setError(e.message);
      else if (e instanceof ApiError && e.status === 422) setError("Confira o título e a data da prova.");
      else setError("Não foi possível salvar a prova. Tente de novo.");
    }
  }

  return (
    <Card style={styles.form}>
      <Text variant="heading">{editing ? "Editar prova" : "Nova prova"}</Text>
      {editing ? null : (
        <View style={styles.chips}>
          {subjects.map((s) => (
            <Chip key={s.id} label={s.name} active={s.id === subjectId} onPress={() => setSubjectId(s.id)} />
          ))}
        </View>
      )}
      <Field label="Título" value={title} onChangeText={setTitle} maxLength={80} />
      <Field label="Data (dd/mm/aaaa)" value={date} onChangeText={setDate} placeholder="dd/mm/aaaa" />
      <ErrorText>{error}</ErrorText>
      <Button
        label={editing ? "Salvar alterações" : "Adicionar prova"}
        disabled={create.isPending || update.isPending}
        onPress={save}
      />
      {editing ? <Button label="Cancelar edição" variant="ghost" onPress={onDone} /> : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { gap: tokens.space.xs },
  actions: { flexDirection: "row", gap: tokens.space.sm, marginTop: tokens.space.sm },
  form: { gap: tokens.space.md },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
});
