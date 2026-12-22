import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";

import { useEnrollments, useRedistribute, useSubjects, useToday } from "@/api/hooks";
import { isoToBr } from "@/lib/date";
import { buildQueue } from "@/session/queue";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { Chip } from "@/ui/Chip";
import { ErrorState } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { useTheme, useThemedStyles, type Colors } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

/** Plano do dia: dias para a prova, divisão dos minutos e a fila do que estudar agora. */
export function HojeSection() {
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [subjectId, setSubjectId] = useState<string | undefined>();
  const today = useToday(subjectId);
  const redistribute = useRedistribute(subjectId);
  const enrollments = useEnrollments();
  const subjects = useSubjects();
  const queue = useMemo(() => (today.data ? buildQueue(today.data) : []), [today.data]);

  const names = new Map((subjects.data ?? []).map((s) => [s.id, s.name]));
  const choices = enrollments.data ?? [];

  if (today.isError) return <ErrorState onRetry={() => today.refetch()} />;
  if (!today.data) return <Text>Carregando…</Text>;

  const t = today.data;
  const empty = queue.length === 0;

  return (
    <>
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

      <Card color={colors.pastel.blue} style={styles.gap}>
        {t.days_to_exam !== null ? (
          <>
            <Text tone="onPastel" style={styles.huge}>
              {String(t.days_to_exam)}
            </Text>
            <Text tone="onPastel" style={styles.label}>
              {t.days_to_exam === 1 ? "dia para a prova" : "dias para a prova"}
            </Text>
            {t.exam_title && t.exam_date ? (
              <Text tone="onPastelMuted">{`${t.exam_title} · ${isoToBr(t.exam_date)}`}</Text>
            ) : null}
          </>
        ) : (
          <>
            <Text tone="onPastel" style={styles.label}>
              Qual é a data da sua prova?
            </Text>
            <Button
              label="Adicionar prova"
              variant="ghost"
              onPress={() => router.push("/voce/provas")}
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

      <Card color={colors.pastel.yellow} style={styles.gap}>
        <Text variant="heading" tone="onPastel">{`Seu dia · ${t.daily_minutes} min`}</Text>
        <Text tone="onPastel">{`Revisão · ${t.minutes.review} min`}</Text>
        <Text tone="onPastel">{`Novas · ${t.minutes.new} min`}</Text>
        <Text tone="onPastel">{`Correção · ${t.minutes.correction} min`}</Text>
      </Card>

      {empty ? <Text variant="heading">Tudo em dia por hoje</Text> : null}

      <View style={styles.list}>
        {t.review.map((r) => (
          <Row key={`r-${r.topic_id}`} title={r.topic_name} note={r.question_id ? "Revisar" : "Concluído"} />
        ))}
        {t.new.length > 0 ? (
          <Row
            title={`${t.new.length} ${t.new.length === 1 ? "questão nova" : "questões novas"}`}
            note="Novas"
          />
        ) : null}
        {t.correction.map((c) => (
          <Row key={`c-${c.mistake_id}`} title={c.topic_name} note="Corrigir" />
        ))}
      </View>

      <Button
        label="Estudar com cronômetro"
        variant="ghost"
        onPress={() => router.push({ pathname: "/aprender/foco", params: { subjectId: t.subject_id } })}
      />
      <Button
        label="Redistribuir"
        variant="ghost"
        onPress={() => redistribute.mutate()}
        disabled={redistribute.isPending}
      />
    </>
  );
}

function Row({ title, note }: { title: string; note: string }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.row}>
      <Text variant="label" style={styles.rowTitle}>
        {title}
      </Text>
      <Text variant="caption">{note}</Text>
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    gap: { gap: tokens.space.sm },
    chips: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
    huge: { fontFamily: tokens.font.title, fontSize: 72, lineHeight: 76 },
    label: { fontFamily: tokens.font.titleMedium, fontSize: 18 },
    list: { gap: tokens.space.sm },
    row: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      padding: tokens.space.md,
      minHeight: tokens.touch.min,
      borderRadius: tokens.radius.option,
      backgroundColor: c.surface,
    },
    rowTitle: { flex: 1, fontSize: 16 },
  });
