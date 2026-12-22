import { useQueryClient } from "@tanstack/react-query";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { AppState, StyleSheet, Vibration, View } from "react-native";

import { activeSessionKey, useSaveStudySession, type StudySessionBody } from "@/api/learn";
import { clearActive, loadActive, pauseAtSave, saveActive, type ActiveSnapshot } from "@/lib/activeSession";
import { focusProgress, validateCustomMinutes, type FocusConfig } from "@/lib/focus";
import { enqueue, isPermanentRejection } from "@/lib/pendingSessions";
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
/** Intervalo entre gravações do snapshot enquanto o relógio corre. */
const SNAPSHOT_EVERY_MS = 15_000;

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
    resume?: string;
  }>();
  const { subjectId } = params;
  const queryClient = useQueryClient();
  const [config, setConfig] = useState(() => readConfig(params));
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
  const [canDefer, setCanDefer] = useState(false);
  const [restoring, setRestoring] = useState(params.resume === "1");
  // Mesmo id em todas as tentativas de salvar: o servidor não duplica as horas.
  const clientId = useRef<string | null>(null);
  const payload = useRef<StudySessionBody | null>(null);
  // Verdadeiro quando a sessão já foi salva, enfileirada ou descartada: o snapshot não volta.
  const closed = useRef(false);
  // Já gravei este snapshot? Daí em diante, se ele sumir ou for de outra sessão, alguém assumiu.
  const wrote = useRef(false);
  const [blocked, setBlocked] = useState(false);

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
  const live = useRef({ watch, config, interruptions });
  live.current = { watch, config, interruptions };

  function snapshotNow(): ActiveSnapshot {
    const l = live.current;
    return {
      subjectId,
      config: l.config,
      watch: l.watch,
      clientId: clientId.current!,
      interruptions: l.interruptions,
      savedAt: Date.now(),
    };
  }

  /** Grava o snapshot, a não ser que a sessão tenha sido descartada ou substituída em outro lugar. */
  async function persist() {
    if (closed.current) return;
    if (wrote.current) {
      const current = await loadActive();
      if (!current || current.clientId !== clientId.current) {
        closed.current = true;
        return;
      }
    }
    await saveActive(snapshotNow());
    wrote.current = true;
  }

  // Restaura a sessão que ficou aberta (pausada: o tempo com o app fechado não conta).
  useEffect(() => {
    if (params.resume !== "1") return;
    let cancelled = false;
    loadActive().then((snap) => {
      if (cancelled) return;
      if (snap && snap.subjectId === subjectId) {
        const paused = pauseAtSave(snap);
        clientId.current = paused.clientId;
        wrote.current = true;
        setConfig(paused.config);
        setWatch(paused.watch);
        setInterruptions(paused.interruptions);
      }
      setRestoring(false);
    });
    return () => {
      cancelled = true;
    };
    // só na abertura da tela
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Grava a cada mudança de estado e a cada 15 s com o relógio correndo; ao sair da tela
  // com a sessão aberta grava de novo, para o banner da aba Aprender mostrar o que foi feito.
  useEffect(() => {
    if (started) void persist();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watch, interruptions, started, finished]);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => void persist(), SNAPSHOT_EVERY_MS);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);
  useEffect(
    () => () => {
      const open = live.current.watch.startedAt !== null;
      const done = open ? persist() : Promise.resolve();
      void done.then(() => queryClient.invalidateQueries({ queryKey: activeSessionKey }));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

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

  async function begin() {
    // Outra sessão aberta (de outra tela ou de antes de fechar o app) não pode ser sobrescrita.
    const other = await loadActive();
    if (other) {
      setBlocked(true);
      return;
    }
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
      if (studied < MIN_SAVE_SECONDS || studied > MAX_SAVE_SECONDS) {
        void discard(false);
        return studied < MIN_SAVE_SECONDS ? setTooShort(true) : setTooLong(true);
      }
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
      await discard(true);
    } catch (e) {
      if (isPermanentRejection(e)) {
        void discard(false);
        return setRejected(true);
      }
      setCanDefer(true);
      setError("Não foi possível salvar. Tente de novo.");
    }
  }

  /** Encerra a sessão para sempre: o snapshot some e não é regravado. */
  async function discard(leave: boolean) {
    closed.current = true;
    await clearActive();
    if (leave) router.back();
  }

  /** Sem rede: guarda a sessão já fechada para o envio automático e sai. */
  async function saveLater() {
    if (!payload.current) return;
    await enqueue(payload.current);
    await discard(true);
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

  if (restoring) {
    return (
      <Screen>
        <Text>Carregando…</Text>
      </Screen>
    );
  }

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
          <Button label="Descartar" variant="ghost" onPress={() => discard(true)} />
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
      <ErrorText>
        {blocked && !started ? "Você tem outra sessão aberta. Retome ou descarte pela aba Aprender." : null}
      </ErrorText>
      {canDefer && error ? <Button label="Salvar depois" variant="ghost" onPress={saveLater} /> : null}
      <Text variant="caption">Este modo não bloqueia outros aplicativos neste aparelho.</Text>
      <Text variant="caption">Se o app fechar, você poderá retomar de onde parou.</Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  clockBox: { alignItems: "center", paddingVertical: tokens.space.xl },
  clock: { fontFamily: tokens.font.title, fontSize: 64, fontVariant: ["tabular-nums"] },
  actions: { gap: tokens.space.sm },
});
