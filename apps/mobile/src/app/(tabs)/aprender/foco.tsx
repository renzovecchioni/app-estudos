import { useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { BookOpen } from "lucide-react-native";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { activeSessionKey, useActiveSession, useSubjectCards } from "@/api/learn";
import { clearActive, pauseAtSave } from "@/lib/activeSession";
import { elapsedSeconds } from "@/lib/stopwatch";
import { focusProgress, validateCustomMinutes, type FocusMethod } from "@/lib/focus";
import { Button } from "@/ui/Button";
import { Chip } from "@/ui/Chip";
import { EmptyState } from "@/ui/EmptyState";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

const METHODS: { value: FocusMethod; label: string }[] = [
  { value: "free", label: "Livre" },
  { value: "pomodoro", label: "Pomodoro 25/5" },
  { value: "custom", label: "Personalizado" },
];

/** Configura a sessão (matéria, método, meta) e abre o cronômetro. Não grava nada por si. */
export default function FocoScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ subjectId?: string }>();
  const cards = useSubjectCards();
  const active = useActiveSession();
  const queryClient = useQueryClient();
  const [picked, setPicked] = useState<string | null>(null);
  const [method, setMethod] = useState<FocusMethod>("free");
  const [minutes, setMinutes] = useState("");
  const [goal, setGoal] = useState("");
  const [error, setError] = useState<string | null>(null);

  if (cards.isError) {
    return (
      <Screen>
        <ErrorState onRetry={() => cards.refetch()} />
      </Screen>
    );
  }

  if (!cards.data || active.isPending) {
    return (
      <Screen>
        <Text>Carregando…</Text>
      </Screen>
    );
  }

  const list = cards.data;

  // Uma sessão por vez: iniciar outra por cima apagaria ou duplicaria o tempo da aberta.
  if (active.data) {
    const snap = pauseAtSave(active.data);
    const name = list.find((c) => c.subject_id === snap.subjectId)?.name ?? "Matéria";
    const studied = focusProgress(snap.config, elapsedSeconds(snap.watch, snap.savedAt)).studiedSeconds;
    return (
      <Screen scroll>
        <Button label="Voltar" variant="ghost" onPress={() => router.back()} />
        <Text variant="title">Começar estudo</Text>
        <Text variant="heading">{`Você tem uma sessão aberta · ${name} · ${Math.floor(studied / 60)} min`}</Text>
        <Text tone="muted">Retome para continuar de onde parou, ou descarte para começar outra. O tempo descartado não é salvo.</Text>
        <Button
          label="Retomar sessão"
          onPress={() =>
            router.replace({
              pathname: "/aprender/[subjectId]/estudar",
              params: { subjectId: snap.subjectId, resume: "1" },
            })
          }
        />
        <Button
          label="Descartar e começar outra"
          variant="ghost"
          onPress={async () => {
            await clearActive();
            queryClient.setQueryData(activeSessionKey, null);
          }}
        />
      </Screen>
    );
  }
  const fromParam = list.some((c) => c.subject_id === params.subjectId) ? params.subjectId : null;
  const subjectId = picked ?? fromParam ?? null;

  function begin() {
    if (!subjectId) return;
    const plan: { method: FocusMethod; minutes?: string; goal?: string } = { method };
    if (method === "custom") {
      const valid = validateCustomMinutes(minutes);
      if (valid === null) {
        setError("Use de 5 a 240 minutos.");
        return;
      }
      plan.minutes = String(valid);
    }
    const clean = goal.trim();
    if (clean) plan.goal = clean;
    setError(null);
    // replace: ao encerrar a sessão o "voltar" leva a quem abriu o foco, não a esta tela de ajustes.
    router.replace({ pathname: "/aprender/[subjectId]/estudar", params: { subjectId, ...plan } });
  }

  return (
    <Screen scroll>
      <Button label="Voltar" variant="ghost" onPress={() => router.back()} />
      <Text variant="title">Começar estudo</Text>

      {list.length === 0 ? (
        <>
          <EmptyState
            icon={BookOpen}
            title="Adicione uma matéria para estudar"
            message="O tempo da sessão é registrado na matéria escolhida."
          />
          <Button label="Adicionar matéria" onPress={() => router.push("/aprender/adicionar")} />
        </>
      ) : (
        <>
          <Text variant="heading">Matéria</Text>
          <View style={styles.chips}>
            {list.map((c) => (
              <Chip
                key={c.subject_id}
                label={c.name}
                active={subjectId === c.subject_id}
                onPress={() => setPicked(c.subject_id)}
              />
            ))}
          </View>

          <Text variant="heading">Método</Text>
          <View style={styles.chips}>
            {METHODS.map((m) => (
              <Chip
                key={m.value}
                label={m.label}
                active={method === m.value}
                onPress={() => {
                  setMethod(m.value);
                  setError(null);
                }}
              />
            ))}
          </View>
          {method === "pomodoro" ? (
            <Text tone="muted">25 minutos de foco e 5 de pausa. Só o foco conta como estudo.</Text>
          ) : null}
          {method === "custom" ? (
            <Field
              label="Duração em minutos"
              value={minutes}
              onChangeText={setMinutes}
              keyboardType="numeric"
              placeholder="De 5 a 240"
              maxLength={3}
            />
          ) : null}

          <Field
            label="Meta da sessão (opcional)"
            value={goal}
            onChangeText={setGoal}
            placeholder="Ex.: terminar a lista 3"
            maxLength={140}
          />

          <Text tone="muted">Este modo não bloqueia outros aplicativos neste aparelho.</Text>
          <Text tone="muted">
            Ele mantém a tela ligada, silencia as notificações do próprio app e conta quantas vezes
            você saiu dele durante a sessão.
          </Text>

          <ErrorText>{error}</ErrorText>
          <Button label="Iniciar" disabled={!subjectId} onPress={begin} />
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
});
