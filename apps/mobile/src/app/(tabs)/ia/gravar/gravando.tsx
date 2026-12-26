import { useQueryClient } from "@tanstack/react-query";
import { usePreventRemove, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";

import { aiErrorMessage, aiKeys, useConsent } from "@/api/ai";
import { useMe } from "@/api/productivity";
import { ConsentCard } from "@/features/ia/ConsentCard";
import { NotesInput } from "@/features/ia/NotesInput";
import { ProcessingSteps } from "@/features/ia/ProcessingSteps";
import { formatElapsed, MAX_MINUTES, shouldWarnLimit, type RecorderState } from "@/features/ia/recording";
import { clearHandoff, peekHandoff, type RecordingHandoff } from "@/features/ia/recordingHandoff";
import { LEFTOVER_TEXT, RecorderControls } from "@/features/ia/RecorderControls";
import { hubHref, recordHref, recordingHref } from "@/features/ia/routes";
import { useLessonRecorder } from "@/features/ia/useLessonRecorder";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { ErrorText } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

const STATE_LABEL: Record<RecorderState, string> = {
  idle: "Microfone desligado",
  recording: "Gravando",
  paused: "Pausada",
  stopped: "Gravação encerrada",
  uploading: "Enviando",
  uploaded: "Aula enviada",
  failed: "O envio falhou",
};

/** Falhas do envio com texto próprio; o resto usa o geral. Nunca o texto cru do servidor. */
function sendErrorText(error: unknown, timezone: string | undefined): string {
  const { code, text } = aiErrorMessage(error, { timezone });
  switch (code) {
    case "too_large":
      return "O áudio passou de 40 MB, o máximo do servidor.";
    case "unsupported_type":
      return "O servidor não reconheceu o formato do áudio.";
    case "invalid":
      return "O servidor recusou a duração do áudio ou alguma nota. Revise as notas e tente de novo.";
    case "conflict":
      return "Você já tem pedidos demais na fila. Espere um terminar e tente de novo.";
    default:
      return text;
  }
}

export default function RecordingNowScreen() {
  const router = useRouter();
  const [lesson] = useState(peekHandoff);
  useEffect(clearHandoff, []);
  if (!lesson) {
    return (
      <Screen>
        <Text variant="title" accessibilityRole="header">
          Gravar aula
        </Text>
        <Text>Nenhuma gravação em andamento.</Text>
        <Button label="Preparar uma gravação" onPress={() => router.replace(recordHref())} />
      </Screen>
    );
  }
  return <Recording lesson={lesson} />;
}

function Recording({ lesson }: { lesson: RecordingHandoff }) {
  const router = useRouter();
  const { colors } = useTheme();
  const queryClient = useQueryClient();
  const me = useMe();
  const consent = useConsent();
  const r = useLessonRecorder(lesson.id);
  const { state, cancelStep, askCancel } = r;

  // Sair desta tela perde o áudio: Voltar, o gesto e o toque na aba viram a pergunta de cancelar.
  usePreventRemove(state !== "uploaded" && cancelStep !== "done", askCancel);
  useEffect(() => {
    if (cancelStep === "done") router.dismissTo(recordHref());
  }, [cancelStep, router]);

  const timezone = me.data?.timezone;
  const errorCode = r.sendError ? aiErrorMessage(r.sendError).code : null;
  useEffect(() => {
    if (errorCode === "consent_required") void queryClient.invalidateQueries({ queryKey: aiKeys.consent });
  }, [errorCode, queryClient]);

  const listening = state === "recording" || state === "paused";
  const percent = Math.round(r.progress * 100);
  const { minutesLeft } = lesson;
  const overQuota = minutesLeft !== null && r.elapsedMs > minutesLeft * 60_000;

  if (state === "uploaded") {
    return (
      <Screen scroll>
        <Text variant="title" accessibilityRole="header">
          Aula enviada
        </Text>
        <Text>{`${lesson.subjectName} · ${formatElapsed(r.elapsedMs)}`}</Text>
        {r.notice ? <Text>{r.notice}</Text> : null}
        {r.leftover ? <Text>{LEFTOVER_TEXT}</Text> : null}
        <Text tone="muted">O servidor cuida do resto, mesmo com o app fechado. Estas são as etapas:</Text>
        <ProcessingSteps status="queued" />
        <Button label="Acompanhar o processamento" onPress={() => router.replace(recordingHref(lesson.id))} />
        <Button label="Voltar para a IA" variant="ghost" onPress={() => router.dismissTo(hubHref())} />
      </Screen>
    );
  }

  return (
    <Screen scroll>
      <Text variant="title" accessibilityRole="header">
        Gravar aula
      </Text>
      <Text tone="muted">{lesson.subjectName}</Text>
      <Text variant="heading" accessibilityLiveRegion="polite">
        {r.starting ? "Abrindo o microfone…" : STATE_LABEL[state]}
      </Text>
      <View
        style={styles.clockBox}
        accessible
        accessibilityLabel={`Tempo gravado ${formatElapsed(r.elapsedMs)}`}
      >
        <Text style={styles.clock}>{formatElapsed(r.elapsedMs)}</Text>
      </View>

      {r.notice ? (
        <Card color={colors.pastel.yellow} accessibilityRole="alert">
          <Text tone="onPastel">{r.notice}</Text>
        </Card>
      ) : null}
      {listening && shouldWarnLimit(r.elapsedMs) ? (
        <Text variant="label" accessibilityRole="alert">
          {`Falta pouco para o limite: a gravação para sozinha aos ${MAX_MINUTES} minutos e é enviada.`}
        </Text>
      ) : null}
      {listening && overQuota ? (
        <Text variant="label" accessibilityRole="alert">
          {`A aula passou dos ${minutesLeft} minutos que restavam na sua cota do mês: o servidor pode recusar o envio.`}
        </Text>
      ) : null}

      {state === "uploading" ? (
        <View style={styles.progress}>
          <Text>{percent >= 100 ? "Áudio enviado, aguardando o servidor…" : `Enviando o áudio: ${percent}%`}</Text>
          <View
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel="Envio do áudio"
            accessibilityValue={{ min: 0, max: 100, now: percent }}
            style={[styles.track, { backgroundColor: colors.border }]}
          >
            <View style={[styles.fill, { width: `${percent}%`, backgroundColor: colors.chart.bar }]} />
          </View>
          <Text variant="caption">Mantenha o app aberto até terminar.</Text>
        </View>
      ) : null}

      <ErrorText>{r.micError ?? r.blocked}</ErrorText>
      {r.blocked && r.leftover && !cancelStep ? <Text>{LEFTOVER_TEXT}</Text> : null}
      {state === "failed" && r.sendError ? (
        <>
          <ErrorText>{sendErrorText(r.sendError, timezone)}</ErrorText>
          {errorCode === "consent_required" && consent.data?.accepted === false ? <ConsentCard consent={consent.data} /> : null}
          <Text variant="caption">O áudio está neste aparelho e pode ser reenviado. Ao sair desta tela ele não pode mais ser enviado.</Text>
        </>
      ) : null}

      <RecorderControls
        state={state}
        starting={r.starting}
        canRetry={!r.blocked}
        cancelStep={cancelStep}
        leftover={r.leftover}
        serverLeft={r.serverLeft}
        onStart={() => void r.begin()}
        onPause={r.pause}
        onResume={r.resume}
        onStop={() => void r.finish()}
        onRetry={() => void r.send()}
        onAskCancel={askCancel}
        onKeep={r.keep}
        onDiscard={() => void r.discard()}
        onLeave={r.leaveAnyway}
      />

      {listening || r.starting ? (
        <Text variant="caption">
          {Platform.OS === "web"
            ? "Não feche nem recarregue esta aba: o áudio só é enviado quando você parar."
            : "Deixe esta tela aberta. Se você sair do app ou bloquear a tela, a gravação pausa e esse trecho da aula não é gravado. Se o app fechar, o áudio se perde."}
        </Text>
      ) : null}
      <NotesInput
        notes={r.notes}
        draft={r.draft}
        onDraft={r.setDraft}
        onAdd={r.addNote}
        onRemove={r.removeNote}
        disabled={state === "uploading" || cancelStep === "deleting" || cancelStep === "failed" || cancelStep === "done"}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  clockBox: { alignItems: "center", paddingVertical: tokens.space.md },
  clock: { fontFamily: tokens.font.title, fontSize: 56, fontVariant: ["tabular-nums"] },
  progress: { gap: tokens.space.xs },
  track: { height: 8, borderRadius: tokens.radius.pill, overflow: "hidden" },
  fill: { height: 8, borderRadius: tokens.radius.pill },
});
