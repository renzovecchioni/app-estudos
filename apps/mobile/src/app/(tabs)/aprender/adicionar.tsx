import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { useCreateSubject, useEnrollments, useSaveEnrollment, useSubjectSearch } from "@/api/hooks";
import type { Subject } from "@/api/types";
import { useDebouncedValue } from "@/lib/useDebouncedValue";
import { Button } from "@/ui/Button";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { subjectColor } from "@/ui/subjectColor";
import { tokens } from "@/ui/tokens";

const DEFAULT_MINUTES = 20;

export default function AdicionarScreen() {
  const router = useRouter();
  // Vindo da busca da Rede, a matéria escolhida já chega digitada e aparece no topo da lista.
  // `subjectId` marca qual delas foi a escolhida lá.
  const { q, subjectId: picked } = useLocalSearchParams<{ q?: string; subjectId?: string }>();
  const [query, setQuery] = useState(q ?? "");
  const debounced = useDebouncedValue(query.trim(), 300);
  const results = useSubjectSearch(debounced);
  const enrollments = useEnrollments();
  const save = useSaveEnrollment();
  const create = useCreateSubject();
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);

  const enrolled = new Set((enrollments.data ?? []).map((e) => e.subject_id));

  function open(subjectId: string) {
    router.replace({ pathname: "/aprender/[subjectId]", params: { subjectId } });
  }

  async function add(subject: Subject) {
    setError(null);
    try {
      await save.mutateAsync({ subjectId: subject.id, daily_minutes: DEFAULT_MINUTES });
      open(subject.id);
    } catch {
      setError("Não foi possível adicionar a matéria. Tente de novo.");
    }
  }

  async function createOwn() {
    setNameError(null);
    const clean = name.trim();
    if (!clean) return setNameError("Digite o nome da matéria.");
    try {
      const subject = await create.mutateAsync(clean);
      await save.mutateAsync({ subjectId: subject.id, daily_minutes: DEFAULT_MINUTES });
      open(subject.id);
    } catch {
      setNameError("Não foi possível criar a matéria. Tente de novo.");
    }
  }

  if (results.isError && !results.data) {
    return (
      <Screen>
        <ErrorState onRetry={() => results.refetch()} />
      </Screen>
    );
  }

  // A matéria escolhida na busca sobe para o topo; se não está na lista (própria de outra
  // pessoa, por exemplo), a lista fica como veio.
  const found = results.data ?? [];
  const list = picked ? [...found.filter((s) => s.id === picked), ...found.filter((s) => s.id !== picked)] : found;
  return (
    <Screen scroll>
      <Button label="Voltar" variant="ghost" onPress={() => router.back()} />
      <Text variant="title">Adicionar matéria</Text>
      <Field
        label="Buscar matéria ou assunto"
        value={query}
        onChangeText={setQuery}
        placeholder="Ex.: Probabilidade"
      />
      <ErrorText>{error}</ErrorText>
      {results.data && list.length === 0 ? (
        <Text tone="muted">Nenhuma matéria encontrada. Use Outros para criar a sua.</Text>
      ) : null}
      <View style={styles.list}>
        {list.map((s) => {
          const added = enrolled.has(s.id);
          const fromSearch = !!picked && s.id === picked;
          return (
            <Pressable
              key={s.id}
              accessibilityRole="button"
              accessibilityLabel={
                added ? `${s.name}, já adicionada` : `Adicionar ${s.name}${fromSearch ? ", encontrada na busca" : ""}`
              }
              accessibilityState={{ disabled: added }}
              disabled={added || save.isPending}
              onPress={() => add(s)}
              style={[styles.row, { backgroundColor: subjectColor(s.name).bg }, added && styles.added]}
            >
              <View style={styles.rowText}>
                {fromSearch ? (
                  <Text variant="label" tone="onPastel">
                    Encontrada na busca
                  </Text>
                ) : null}
                <Text variant="heading" tone="onPastel">
                  {s.name}
                </Text>
                <Text variant="caption" tone="onPastelMuted">
                  {s.topic_count === 1 ? "1 assunto" : `${s.topic_count} assuntos`}
                </Text>
                {s.matched_topics.length > 0 ? (
                  <Text variant="caption" tone="onPastelMuted">
                    {`Assunto: ${s.matched_topics.join(", ")}`}
                  </Text>
                ) : null}
              </View>
              {added ? (
                <Text variant="label" tone="onPastel">
                  Adicionada
                </Text>
              ) : null}
            </Pressable>
          );
        })}
      </View>
      <View style={styles.others}>
        <Text variant="heading">Outros</Text>
        <Text tone="muted">
          Não achou? Crie sua matéria e adicione suas próprias questões, materiais e anotações.
        </Text>
        {creating ? (
          <>
            <Field label="Nome da matéria" value={name} onChangeText={setName} maxLength={120} />
            <ErrorText>{nameError}</ErrorText>
            <Button
              label="Criar e adicionar"
              onPress={createOwn}
              disabled={create.isPending || save.isPending}
            />
          </>
        ) : (
          <Button label="Criar minha matéria" variant="ghost" onPress={() => setCreating(true)} />
        )}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  list: { gap: tokens.space.sm },
  row: {
    minHeight: tokens.touch.button,
    borderRadius: tokens.radius.card,
    padding: tokens.space.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.space.sm,
  },
  added: { opacity: 0.6 },
  rowText: { flex: 1, gap: 2 },
  others: { gap: tokens.space.sm, marginTop: tokens.space.md },
});
