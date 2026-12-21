import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { useSaveStudySession, type StudySessionBody } from "@/api/learn";
import {
  elapsedSeconds,
  initial,
  newClientId,
  pause,
  resume,
  start,
  type Stopwatch,
} from "@/lib/stopwatch";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

/** Abaixo disto a sessão não é salva (o servidor também recusa). */
export const MIN_SAVE_SECONDS = 60;

function clock(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export default function EstudarScreen() {
  const router = useRouter();
  const { subjectId } = useLocalSearchParams<{ subjectId: string }>();
  const save = useSaveStudySession();
  const [watch, setWatch] = useState<Stopwatch>(initial);
  const [, setTick] = useState(0);
  const [finished, setFinished] = useState(false);
  const [tooShort, setTooShort] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Mesmo id em todas as tentativas de salvar: o servidor não duplica as horas.
  const clientId = useRef<string | null>(null);
  const payload = useRef<StudySessionBody | null>(null);

  const running = watch.runningSince !== null;
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setTick((t) => t + 1), 500);
    return () => clearInterval(id);
  }, [running]);

  const seconds = elapsedSeconds(watch, Date.now());
  const started = watch.startedAt !== null;

  function begin() {
    clientId.current = newClientId();
    setWatch((w) => start(w, Date.now()));
  }

  async function finish() {
    setError(null);
    if (!payload.current) {
      const now = Date.now();
      const stopped = pause(watch, now);
      const studied = elapsedSeconds(stopped, now);
      setWatch(stopped);
      setFinished(true);
      if (studied < MIN_SAVE_SECONDS) return setTooShort(true);
      payload.current = {
        client_id: clientId.current!,
        subject_id: subjectId,
        started_at: new Date(stopped.startedAt!).toISOString(),
        ended_at: new Date(now).toISOString(),
        studied_seconds: studied,
      };
    }
    try {
      await save.mutateAsync(payload.current);
      router.back();
    } catch {
      setError("Não foi possível salvar. Tente de novo.");
    }
  }

  return (
    <Screen scroll>
      {!started ? <Button label="Voltar" variant="ghost" onPress={() => router.back()} /> : null}
      <Text variant="title">Começar estudo</Text>
      <View style={styles.clockBox} accessible accessibilityLabel={`Tempo estudado ${clock(seconds)}`}>
        <Text style={styles.clock}>{clock(seconds)}</Text>
      </View>
      {tooShort ? (
        <>
          <Text tone="muted">Sessões com menos de 1 minuto não são salvas.</Text>
          <Button label="Descartar" variant="ghost" onPress={() => router.back()} />
        </>
      ) : (
        <View style={styles.actions}>
          {!started ? <Button label="Iniciar" onPress={begin} /> : null}
          {started && !finished ? (
            <Button
              label={running ? "Pausar" : "Retomar"}
              variant="ghost"
              onPress={() => setWatch((w) => (running ? pause(w, Date.now()) : resume(w, Date.now())))}
            />
          ) : null}
          {started ? (
            <Button label="Encerrar e salvar" onPress={finish} disabled={save.isPending} />
          ) : null}
        </View>
      )}
      <ErrorText>{error}</ErrorText>
      <Text variant="caption">
        Fechar o app durante a sessão perde o tempo registrado. O modo foco completo vem depois.
      </Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  clockBox: { alignItems: "center", paddingVertical: tokens.space.xl },
  clock: { fontFamily: tokens.font.title, fontSize: 64, fontVariant: ["tabular-nums"] },
  actions: { gap: tokens.space.sm },
});
