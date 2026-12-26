import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import {
  aiCodeText,
  aiErrorMessage,
  isRecordingActive,
  useDeleteRecording,
  useRecording,
  useRetryRecording,
} from "@/api/ai";
import { ApiError } from "@/api/client";
import { useSubjectCards } from "@/api/learn";
import { useMe } from "@/api/productivity";
import { ProcessingSteps } from "@/features/ia/ProcessingSteps";
import { RecordingReady } from "@/features/ia/RecordingReady";
import { durationText, RECORDING_STATUS_LABEL } from "@/features/ia/recordingText";
import { RetentionSection } from "@/features/ia/RetentionSection";
import { recordingsHref } from "@/features/ia/routes";
import { TwoTapButton } from "@/features/ia/TwoTapButton";
import { useConsentGate } from "@/features/ia/useConsentGate";
import { useRefetchOnFocus } from "@/lib/useRefetchOnFocus";
import { Button } from "@/ui/Button";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

const is404 = (error: unknown) => error instanceof ApiError && error.status === 404;

/** Uma gravação: o processamento, a falha com nova tentativa ou o resumo e a transcrição para conferir. */
export default function RecordingScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const { id: rawId } = useLocalSearchParams<{ id: string }>();
  const id = rawId ?? "";
  const me = useMe();
  const timezone = me.data?.timezone;
  const subjects = useSubjectCards();
  const gate = useConsentGate();
  // Depois de apagar a tela não relê mais a gravação (ela sumiu do servidor): a consulta passa a uma chave desligada.
  const [leaving, setLeaving] = useState(false);
  const query = useRecording(leaving ? "" : id);
  const { refetch } = query;
  useRefetchOnFocus(useCallback((options) => (leaving ? Promise.resolve() : refetch(options)), [leaving, refetch]));
  const retry = useRetryRecording();
  const remove = useDeleteRecording();

  const r = query.data;
  const readError = query.isError ? aiErrorMessage(query.error, { timezone }) : null;
  const loadError = readError && !r ? readError : null;
  const retryError = retry.isError ? aiErrorMessage(retry.error, { timezone }) : null;
  useEffect(() => {
    if ([readError, retryError].some((e) => e?.code === "consent_required")) gate();
  }, [readError?.code, retryError?.code, gate]);

  const goBack = () => (router.canGoBack() ? router.back() : router.replace(recordingsHref()));
  const dropped = () => {
    setLeaving(true);
    if (router.canGoBack()) router.back();
    else router.replace(recordingsHref());
  };
  const removeIt = () => remove.mutate(id, { onSuccess: dropped });
  const removeError = remove.isError ? aiErrorMessage(remove.error, { timezone }).text : null;
  const subject = subjects.data?.find((s) => s.subject_id === r?.subject_id)?.name;

  let body;
  if (loadError) {
    body = is404(query.error) ? (
      <View style={styles.block}>
        <Text variant="heading">Gravação não encontrada</Text>
        <Text tone="muted">Ela pode ter sido apagada ou ter passado do prazo de guarda.</Text>
      </View>
    ) : loadError.code === "consent_required" ? null : (
      <ErrorState message={loadError.text} onRetry={() => refetch()} />
    );
  } else if (!r) {
    body = <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel="Carregando" color={colors.ink} />;
  } else if (r.status === "created") {
    body = (
      <View style={styles.block}>
        <Text variant="heading">Áudio não enviado</Text>
        <Text>
          Esta gravação foi cadastrada, mas o áudio não chegou ao servidor. Se você saiu da tela de gravação, o áudio se
          perdeu: apague esta e grave de novo. Sem áudio, ela some sozinha em 7 dias.
        </Text>
      </View>
    );
  } else if (isRecordingActive(r.status)) {
    body = (
      <View style={styles.block}>
        <View accessible accessibilityLiveRegion="polite" accessibilityLabel={RECORDING_STATUS_LABEL[r.status]}>
          <ProcessingSteps status={r.status as "queued" | "transcribing" | "summarizing"} />
        </View>
        <Text tone="muted">
          O servidor cuida do resto, mesmo com o app fechado. Você pode sair desta tela: a gravação continua e fica em Minhas
          gravações.
        </Text>
      </View>
    );
  } else if (r.status === "failed") {
    body = (
      <View style={styles.block}>
        <Text variant="heading" accessibilityRole="header">
          Falhou
        </Text>
        <Text accessibilityRole="alert">{aiCodeText(r.error_code)}</Text>
        {r.retryable ? (
          <>
            <Text variant="caption">
              Tentar de novo gasta a cota outra vez. A transcrição que já ficou pronta é reaproveitada, sem cobrar os
              minutos de novo.
            </Text>
            <Button label="Tentar de novo" disabled={retry.isPending} onPress={() => retry.mutate(id)} />
          </>
        ) : (
          <Text variant="caption">Esta falha se repete: não adianta tentar de novo. Apague a gravação e grave outra vez.</Text>
        )}
        <ErrorText>{retryError && retryError.code !== "consent_required" ? retryError.text : null}</ErrorText>
      </View>
    );
  } else if (r.output) {
    body = <RecordingReady id={id} subjectId={r.subject_id} output={r.output} timezone={timezone} />;
  } else {
    body = <Text>Esta gravação está em um estado que esta versão do app não conhece. Atualize o app.</Text>;
  }

  return (
    <Screen scroll onRefresh={() => (leaving ? Promise.resolve() : refetch())}>
      <View style={styles.top}>
        <Button label="Voltar" variant="ghost" onPress={goBack} />
      </View>
      <Text variant="title" accessibilityRole="header">
        {r?.title ?? "Gravação"}
      </Text>
      {r ? (
        <Text tone="muted">
          {[subject, durationText(r.duration_ms), RECORDING_STATUS_LABEL[r.status]].filter(Boolean).join(" · ")}
        </Text>
      ) : null}
      {r && readError && readError.code !== "consent_required" ? (
        <View style={styles.block}>
          <ErrorText>{`Não foi possível atualizar. ${readError.text}`}</ErrorText>
          <Button label="Tentar atualizar" variant="ghost" onPress={() => void refetch()} />
        </View>
      ) : null}
      {body}
      {r ? <RetentionSection recording={r} timezone={timezone} /> : null}
      {r ? (
        <View style={styles.block}>
          <TwoTapButton
            label="Apagar gravação"
            confirmLabel="Confirmar exclusão"
            disabled={remove.isPending}
            onConfirm={removeIt}
          />
          <Text variant="caption">Apaga o áudio, a transcrição e o resumo. O que você já salvou na matéria fica.</Text>
          <ErrorText>{removeError}</ErrorText>
        </View>
      ) : null}
      <Button label="Minhas gravações" variant="ghost" onPress={() => router.dismissTo(recordingsHref())} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  top: { alignItems: "flex-start" },
  block: { gap: tokens.space.md },
});
