import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { useEnrollments, useRedistribute, useSubjects, useToday } from "@/api/hooks";
import { buildQueue } from "@/session/queue";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { Chip } from "@/ui/Chip";
import { ErrorState } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { tokens } from "@/ui/tokens";

export default function HojeScreen() {
  const router = useRouter();
  const [subjectId, setSubjectId] = useState<string | undefined>();
  const today = useToday(subjectId);
  const redistribute = useRedistribute(subjectId);
  const enrollments = useEnrollments();
  const subjects = useSubjects();
  const queue = useMemo(() => (today.data ? buildQueue(today.data) : []), [today.data]);

  const names = new Map((subjects.data ?? []).map((s) => [s.id, s.name]));
  const choices = enrollments.data ?? [];

  if (today.isError) {
    return (
      <Screen>
        <ErrorState onRetry={() => today.refetch()} />
      </Screen>
    );
  }
  if (!today.data) {
    return (
      <Screen>
        <Text style={styles.body}>Carregando…</Text>
      </Screen>
    );
  }

  const t = today.data;
  const empty = queue.length === 0;

  return (
    <Screen scroll>
      <Text style={styles.title}>Hoje</Text>

      {choices.length > 1 ? (
        <View style={styles.chips}>
          {choices.map((e) => (
            <Chip
              key={e.subject_id}
              label={names.get(e.subject_id) ?? "Disciplina"}
              active={(subjectId ?? t.subject_id) === e.subject_id}
              onPress={() => setSubjectId(e.subject_id)}
            />
          ))}
        </View>
      ) : null}

      <Card color={tokens.colors.pastel.blue} style={styles.gap}>
        {t.days_to_exam !== null && t.days_to_exam < 0 ? (
          <>
            <Text style={styles.label}>Sua prova já passou</Text>
            <Button
              label="Atualizar data da prova"
              variant="ghost"
              onPress={() => router.push("/onboarding")}
            />
          </>
        ) : t.days_to_exam !== null ? (
          <>
            <Text style={styles.huge}>{String(t.days_to_exam)}</Text>
            <Text style={styles.label}>
              {t.days_to_exam === 1 ? "dia para a prova" : "dias para a prova"}
            </Text>
          </>
        ) : (
          <>
            <Text style={styles.label}>Qual é a data da sua prova?</Text>
            <Button
              label="Adicionar data da prova"
              variant="ghost"
              onPress={() => router.push("/onboarding")}
            />
          </>
        )}
        <Button
          label="Começar"
          disabled={empty}
          onPress={() =>
            router.push({ pathname: "/sessao", params: { queue: JSON.stringify(queue) } })
          }
        />
      </Card>

      <Card color={tokens.colors.pastel.yellow} style={styles.gap}>
        <Text style={styles.heading}>{`Seu dia · ${t.daily_minutes} min`}</Text>
        <Text style={styles.body}>{`Revisão · ${t.minutes.review} min`}</Text>
        <Text style={styles.body}>{`Novas · ${t.minutes.new} min`}</Text>
        <Text style={styles.body}>{`Correção · ${t.minutes.correction} min`}</Text>
      </Card>

      {empty ? <Text style={styles.heading}>Tudo em dia por hoje</Text> : null}

      <View style={styles.list}>
        {t.review.map((r) => (
          <Row key={`r-${r.topic_id}`} title={r.topic_name} note={r.question_id ? "Revisar" : "Concluído"} />
        ))}
        {t.new.length > 0 ? (
          <Row title={`${t.new.length} ${t.new.length === 1 ? "questão nova" : "questões novas"}`} note="Novas" />
        ) : null}
        {t.correction.map((c) => (
          <Row key={`c-${c.mistake_id}`} title={c.topic_name} note="Corrigir" />
        ))}
      </View>

      <Button
        label="Redistribuir"
        variant="ghost"
        onPress={() => redistribute.mutate()}
        disabled={redistribute.isPending}
      />
    </Screen>
  );
}

function Row({ title, note }: { title: string; note: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowTitle}>{title}</Text>
      <Text style={styles.rowNote}>{note}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { fontFamily: tokens.font.title, fontSize: 32, color: tokens.colors.ink },
  gap: { gap: tokens.space.sm },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
  huge: { fontFamily: tokens.font.title, fontSize: 72, lineHeight: 76, color: tokens.colors.ink },
  label: { fontFamily: tokens.font.titleMedium, fontSize: 18, color: tokens.colors.ink },
  heading: { fontFamily: tokens.font.title, fontSize: 20, color: tokens.colors.ink },
  body: { fontFamily: tokens.font.body, fontSize: 16, color: tokens.colors.ink },
  list: { gap: tokens.space.sm },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: tokens.space.md,
    minHeight: tokens.touch.min,
    borderRadius: tokens.radius.option,
    backgroundColor: tokens.colors.surface,
  },
  rowTitle: { flex: 1, fontFamily: tokens.font.bodyMedium, fontSize: 16, color: tokens.colors.ink },
  rowNote: { fontFamily: tokens.font.bodyMedium, fontSize: 13, color: "#55554F" },
});
