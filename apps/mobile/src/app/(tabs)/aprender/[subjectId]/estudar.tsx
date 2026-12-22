import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { AppState, StyleSheet, Vibration, View } from "react-native";

import { ApiError } from "@/api/client";
import { useSaveStudySession, type StudySessionBody } from "@/api/learn";
import { focusProgress, validateCustomMinutes, type FocusConfig } from "@/lib/focus";
import { setFocusActive } from "@/lib/reminders";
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

/** Abaixo disto a sessão não é salva (o app não envia; o servidor aceita desde 1 s). */
export const MIN_SAVE_SECONDS = 60;
/** Acima disto o servidor recusa (422): quase sempre o cronômetro ficou ligado por esquecimento. */
export const MAX_SAVE_SECONDS = 12 * 3600;

/** 4xx permanente: repetir o mesmo corpo nunca vai dar certo (401, 408 e 429 voltam a tentar). */
function isPermanentRejection(e: unknown): boolean {
  return (
    e instanceof ApiError &&
    !e.network &&
    e.status >= 400 &&
    e.status < 500 &&
    ![401, 408, 429].includes(e.status)
  );
}

function clock(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

const KEEP_AWAKE_TAG = "modo-foco";
const MAX_INTERRUPTIONS = 1000;
const MAX_GOAL = 140;

/** Lê o plano dos parâmetros da rota; método desconhecido ou minutos inválidos viram modo livre. */
function readConfig(params: { method?: string; minutes?: string; goal?: string }): FocusConfig {
  const goal = (params.goal ?? "").trim().slice(0, MAX_GOAL);
  if (params.method === "pomodoro") return { method: "pomodoro", plannedSeconds: null, goal };
  if (params.method === "custom") {
    const minutes = validateCustomMinutes(params.minutes ?? "");
    if (minutes !== null) return { method: "custom", plannedSeconds: minutes * 60, goal };
  }
  return { method: "free", plannedSeconds: null, goal };
}

export default function EstudarScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    subjectId: string;
    method?: string;
    minutes?: string;
    goal?: string;
  }>();
  const { subjectId } = params;
  const config = useRef(readConfig(params)).current;
  const save = useSaveStudySession();
  const [watch, setWatch] = useState<Stopwatch>(initial);
  const [, setTick] = useState(0);
  const [finished, setFinished] = useState(false);
  const [tooShort, setTooShort] = useState(false);
  const [tooLong, setTooLong] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [interruptions, setInterruptions] = useState(0);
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
  const progress = focusProgress(config, seconds);
  const sessionOn = started && !finished;

  // O que os ouvintes do AppState leem: o valor de agora, não o do render que os criou.
  const live = useRef({ watch, config });
  live.current = { watch, config };

  // Tela ligada só enquanto o relógio corre.
  useEffect(() => {
    if (!running) return;
    activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
    return () => {
      deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
    };
  }, [running]);

  // Notificações do próprio app silenciadas durante toda a sessão (pausar não a encerra).
  useEffect(() => {
    setFocusActive(sessionOn);
  }, [sessionOn]);
  useEffect(() => () => setFocusActive(false), []);

  // Sair do app com o relógio correndo e em fase de foco é uma interrupção.
  useEffect(() => {
    // A tela só existe com o app aberto; `AppState.currentState` pode vir "unknown" no início.
    let previous: string = "active";
    const sub = AppState.addEventListener("change", (next) => {
      const was = previous;
      previous = next;
      if (was !== "active" || next === "active") return;
      const { watch: w, config: c } = live.current;
      if (w.runningSince === null) return;
      if (focusProgress(c, elapsedSeconds(w, Date.now())).phase !== "focus") return;
      setInterruptions((n) => Math.min(n + 1, MAX_INTERRUPTIONS));
    });
    return () => sub.remove();
  }, []);

  // Vibra na troca foco↔pausa e ao concluir; o início da sessão não vibra.
  const lastPhase = useRef(progress.phase);
  useEffect(() => {
    if (lastPhase.current === progress.phase) return;
    lastPhase.current = progress.phase;
    if (started) Vibration.vibrate(200);
  }, [progress.phase, started]);

  // Personalizado concluído: congela o relógio.
  useEffect(() => {
    if (running && progress.phase === "done") setWatch((w) => pause(w, Date.now()));
  }, [running, progress.phase]);

  function begin() {
    clientId.current = newClientId();
    setWatch((w) => start(w, Date.now()));
  }

  async function finish() {
    setError(null);
    if (!payload.current) {
      const now = Date.now();
      const stopped = pause(watch, now);
      const studied = focusProgress(config, elapsedSeconds(stopped, now)).studiedSeconds;
      setWatch(stopped);
      setFinished(true);
      setConfirming(false);
      if (studied < MIN_SAVE_SECONDS) return setTooShort(true);
      if (studied > MAX_SAVE_SECONDS) return setTooLong(true);
      payload.current = {
        client_id: clientId.current!,
        subject_id: subjectId,
        started_at: new Date(stopped.startedAt!).toISOString(),
        ended_at: new Date(now).toISOString(),
        studied_seconds: studied,
        method: config.method,
        ...(config.goal ? { goal: config.goal } : {}),
        ...(config.method === "custom" ? { planned_seconds: config.plannedSeconds! } : {}),
        interruptions,
      };
    }
    try {
      await save.mutateAsync(payload.current);
      router.back();
    } catch (e) {
      if (isPermanentRejection(e)) return setRejected(true);
      setError("Não foi possível salvar. Tente de novo.");
    }
  }

  const clockValue = config.method === "free" ? seconds : (progress.remainingSeconds ?? 0);
  const phaseLabel = !started
    ? null
    : progress.phase === "done"
      ? "Concluído"
      : progress.phase === "break"
        ? "Pausa"
        : config.method === "pomodoro"
          ? `Foco · ciclo ${progress.cycle}`
          : config.method === "custom"
            ? "Foco"
            : null;
  const done = progress.phase === "done";
  const needsConfirm = config.method !== "free" && !done;
  const endLabel = finished
    ? done
      ? "Salvar sessão"
      : "Encerrar e salvar"
    : config.method === "free"
      ? "Encerrar e salvar"
      : done
        ? "Salvar sessão"
        : "Encerrar";

  return (
    <Screen scroll>
      {!started ? <Button label="Voltar" variant="ghost" onPress={() => router.back()} /> : null}
      <Text variant="title">Começar estudo</Text>
      {config.goal ? <Text variant="heading">{`Meta: ${config.goal}`}</Text> : null}
      {phaseLabel ? <Text tone="muted">{phaseLabel}</Text> : null}
      <View
        style={styles.clockBox}
        accessible
        accessibilityLabel={`${config.method === "free" ? "Tempo estudado" : "Tempo restante"} ${clock(clockValue)}`}
      >
        <Text style={styles.clock}>{clock(clockValue)}</Text>
      </View>
      {tooShort || tooLong || rejected ? (
        <>
          <Text tone="muted">
            {tooShort
              ? "Sessões com menos de 1 minuto não são salvas."
              : tooLong
                ? "Sessões acima de 12 horas não são salvas. Provavelmente o cronômetro ficou ligado."
                : "Esta sessão foi recusada pelo servidor e não pode ser salva."}
          </Text>
          <Button label="Descartar" variant="ghost" onPress={() => router.back()} />
        </>
      ) : confirming ? (
        <View style={styles.actions}>
          <Text variant="heading">{`Encerrar agora? Você estudou ${Math.floor(progress.studiedSeconds / 60)} min.`}</Text>
          <Button label="Salvar e encerrar" onPress={finish} disabled={save.isPending} />
          <Button label="Continuar" variant="ghost" onPress={() => setConfirming(false)} />
        </View>
      ) : (
        <View style={styles.actions}>
          {!started ? <Button label="Iniciar" onPress={begin} /> : null}
          {sessionOn && !done ? (
            <Button
              label={running ? "Pausar" : "Retomar"}
              variant="ghost"
              onPress={() => setWatch((w) => (running ? pause(w, Date.now()) : resume(w, Date.now())))}
            />
          ) : null}
          {started ? (
            <Button
              label={endLabel}
              onPress={() => (!finished && needsConfirm ? setConfirming(true) : finish())}
              disabled={save.isPending}
            />
          ) : null}
        </View>
      )}
      <ErrorText>{error}</ErrorText>
      <Text variant="caption">Este modo não bloqueia outros aplicativos neste aparelho.</Text>
      <Text variant="caption">Fechar o app durante a sessão perde o tempo registrado.</Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  clockBox: { alignItems: "center", paddingVertical: tokens.space.xl },
  clock: { fontFamily: tokens.font.title, fontSize: 64, fontVariant: ["tabular-nums"] },
  actions: { gap: tokens.space.sm },
});
