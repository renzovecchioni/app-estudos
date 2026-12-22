import { useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { useSaveEnrollment, useSubjects } from "@/api/hooks";
import { useCreateExam } from "@/api/productivity";
import { parseBrDate } from "@/lib/date";
import { Button } from "@/ui/Button";
import { Chip } from "@/ui/Chip";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Screen } from "@/ui/Screen";
import { useThemedStyles, type Colors } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

export default function OnboardingScreen() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const subjects = useSubjects();
  const save = useSaveEnrollment();
  const createExam = useCreateExam();
  const [subjectId, setSubjectId] = useState<string | null>(null);
  const [date, setDate] = useState("");
  const [minutes, setMinutes] = useState("20");
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    if (!subjectId) return;
    const examDate = parseBrDate(date);
    if (examDate === "invalid") return setError("Data inválida. Use dd/mm/aaaa.");
    const daily = Number(minutes);
    if (!Number.isInteger(daily) || daily < 5) return setError("Use pelo menos 5 minutos por dia.");
    try {
      await save.mutateAsync({ subjectId, daily_minutes: daily });
    } catch {
      return setError("Não foi possível salvar. Tente de novo.");
    }
    if (examDate) {
      // A matrícula já está salva; repetir é seguro (PUT idempotente).
      try {
        await createExam.mutateAsync({ subject_id: subjectId, title: "Prova", exam_date: examDate });
      } catch {
        return setError("Não foi possível salvar a data da prova. Confira e tente de novo.");
      }
    }
    router.replace("/");
  }

  return (
    <Screen scroll>
      <Text style={styles.title}>O que você vai estudar?</Text>
      {subjects.isError ? (
        <ErrorState onRetry={() => subjects.refetch()} />
      ) : (
        <View style={styles.chips}>
          {(subjects.data ?? []).map((s) => (
            <Chip key={s.id} label={s.name} active={s.id === subjectId} onPress={() => setSubjectId(s.id)} />
          ))}
        </View>
      )}
      <Field label="Data da prova (dd/mm/aaaa)" value={date} onChangeText={setDate} placeholder="Opcional" />
      <Field label="Minutos por dia" value={minutes} onChangeText={setMinutes} keyboardType="number-pad" />
      <ErrorText>{error}</ErrorText>
      <Button label="Continuar" onPress={submit} disabled={!subjectId || save.isPending || createExam.isPending} />
    </Screen>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
  title: { fontFamily: tokens.font.title, fontSize: 32, color: c.ink, marginTop: tokens.space.xl },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
});
