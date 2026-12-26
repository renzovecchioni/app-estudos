import { Square, SquareCheck } from "lucide-react-native";
import { requestRecordingPermissionsAsync } from "expo-audio";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Linking, Platform, Pressable, StyleSheet, View } from "react-native";

import { aiErrorMessage, useAiUsage, useConsent, useCreateRecording, useDeleteRecording } from "@/api/ai";
import { ApiError } from "@/api/client";
import { useSubjectCards } from "@/api/learn";
import { useMe } from "@/api/productivity";
import type { RetentionDays } from "@/api/types";
import { isRecorderSupported } from "@/features/ia/audio";
import { isProviderUnavailable, ProviderBanner } from "@/features/ia/ProviderBanner";
import { MAX_MINUTES } from "@/features/ia/recording";
import { handOffRecording } from "@/features/ia/recordingHandoff";
import { DEFAULT_RETENTION, RetentionPicker } from "@/features/ia/RetentionPicker";
import { hubHref, recordingNowHref, recordingsHref } from "@/features/ia/routes";
import { useConsentGate } from "@/features/ia/useConsentGate";
import { formatDateTimeIn } from "@/lib/date";
import { formatInt } from "@/lib/format";
import { useRefetchOnFocus } from "@/lib/useRefetchOnFocus";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { Chip } from "@/ui/Chip";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

const TITLE_MAX = 120;
const AUTHORIZATION =
  "Tenho autorização para gravar esta aula: o professor e os colegas que podem aparecer no áudio sabem da gravação e concordam.";

/** Texto próprio do cadastro; o resto usa o geral. Nunca o texto cru do servidor. */
function createErrorText(error: unknown, timezone: string | undefined): string {
  const { code, text } = aiErrorMessage(error, { timezone });
  if (code === "conflict")
    return "Você já tem 5 gravações em aberto, o máximo. Espere uma ficar pronta; as que não foram enviadas somem sozinhas em 7 dias.";
  if (code === "invalid") return "O servidor não aceitou os dados. Confira a matéria e a autorização e tente de novo.";
  return text;
}

/** Preparo da gravação: tudo o que pode impedir o envio é conferido aqui, antes da aula. */
export default function RecordScreen() {
  const router = useRouter();
  const me = useMe();
  const timezone = me.data?.timezone;
  const usage = useAiUsage();
  const consent = useConsent();
  const subjects = useSubjectCards();
  const create = useCreateRecording();
  const remove = useDeleteRecording();
  const gate = useConsentGate();
  const [subjectId, setSubjectId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [retention, setRetention] = useState<RetentionDays>(DEFAULT_RETENTION);
  const [authorized, setAuthorized] = useState(false);
  const [denied, setDenied] = useState<{ canAskAgain: boolean } | null>(null);
  const [starting, setStarting] = useState(false);
  useRefetchOnFocus(usage.refetch);

  const createCode = create.isError ? aiErrorMessage(create.error).code : null;
  const needsConsent = consent.data?.accepted === false || createCode === "consent_required";
  useEffect(() => {
    if (needsConsent) gate();
  }, [needsConsent, gate]);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const unavailable = isProviderUnavailable(usage.data, usage.error);
  const meter = usage.data?.monthly_recording_minutes;
  const left = meter ? Math.max(0, meter.limit - meter.used) : null;
  const subject = subjects.data?.find((s) => s.subject_id === subjectId);
  const issue = !subject ? "Escolha a matéria." : !authorized ? "Confirme a autorização para gravar." : null;
  const ready = !issue && !!consent.data && !unavailable && left !== 0;

  // O estado só chega no render seguinte: um segundo toque colado no primeiro passaria.
  const inFlight = useRef(false);
  async function start() {
    if (!ready || !subject || !consent.data || inFlight.current) return;
    inFlight.current = true;
    setStarting(true);
    setDenied(null);
    create.reset();
    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        setDenied({ canAskAgain: permission.canAskAgain });
        return;
      }
      const created = await create.mutateAsync({
        subject_id: subject.subject_id,
        ...(title.trim() ? { title: title.trim() } : {}),
        consent_recording: true,
        consent_version: consent.data.text_version,
        retention_days: retention,
      });
      if (!mounted.current) {
        // Saiu da tela no meio do cadastro: não abre o microfone nem deixa a vaga ocupada.
        remove.mutate(created.id);
        return;
      }
      handOffRecording({ id: created.id, subjectName: subject.name, minutesLeft: left });
      setAuthorized(false); // vale para uma gravação só
      router.push(recordingNowHref());
    } catch (error) {
      // A tela lê o erro de `create`. 422 pode ser o texto dos termos que mudou: relê a versão atual.
      if (error instanceof ApiError && error.status === 422) void consent.refetch();
    } finally {
      inFlight.current = false;
      setStarting(false);
    }
  }

  const goBack = () => (router.canGoBack() ? router.back() : router.replace(hubHref()));
  const noTranscriber = createCode === "unavailable" || createCode === "busy";

  return (
    <Screen scroll>
      <View style={styles.top}>
        <Button label="Voltar" variant="ghost" onPress={goBack} />
        <Button label="Minhas gravações" variant="ghost" onPress={() => router.push(recordingsHref())} />
      </View>
      <Text variant="title" accessibilityRole="header">
        Gravar aula
      </Text>
      <ProviderBanner usage={usage.data} error={usage.error} />
      {isRecorderSupported() ? (
        <>
          <Text tone="muted">
            O áudio é transcrito no servidor do app e a IA faz um resumo para você conferir. A gravação é só sua.
          </Text>

          <Text variant="heading">1. Matéria</Text>
          {subjects.isError ? <ErrorState onRetry={() => subjects.refetch()} /> : null}
          {subjects.data?.length === 0 ? (
            <Text tone="muted">Você ainda não tem matérias. Adicione uma na aba Aprender para gravar aulas.</Text>
          ) : null}
          <View style={styles.chips}>
            {subjects.data?.map((s) => (
              <Chip
                key={s.subject_id}
                label={s.name}
                accessibilityLabel={`Matéria ${s.name}`}
                active={s.subject_id === subjectId}
                onPress={() => setSubjectId(s.subject_id)}
              />
            ))}
          </View>
          <Field
            label="Título (opcional)"
            value={title}
            onChangeText={setTitle}
            maxLength={TITLE_MAX}
            placeholder="Ex.: Aula 3, Teorema de Bayes"
          />

          <Text variant="heading">2. Por quanto tempo guardar</Text>
          <RetentionPicker value={retention} onChange={setRetention} />

          <Text variant="heading">3. Autorização</Text>
          {consent.isError ? (
            <ErrorState message={aiErrorMessage(consent.error).text} onRetry={() => consent.refetch()} />
          ) : null}
          <AuthorizationCheck checked={authorized} onToggle={() => setAuthorized((v) => !v)} />

          {meter ? (
            left === 0 ? (
              <Text accessibilityRole="alert" variant="label">
                {`Você usou os ${formatInt(meter.limit)} minutos de gravação deste mês. Renova em ${formatDateTimeIn(meter.resets_at, timezone)}.`}
              </Text>
            ) : (
              <Text variant="label">
                {`Restam ${formatInt(left!)} de ${formatInt(meter.limit)} minutos de gravação neste mês.`}
              </Text>
            )
          ) : null}
          <Text variant="caption">{`Cada aula pode ter até ${MAX_MINUTES} minutos.`}</Text>

          {denied ? <PermissionDenied canAskAgain={denied.canAskAgain} /> : null}
          {noTranscriber ? (
            <Card style={styles.box} accessibilityRole="alert">
              <Text variant="heading">A transcrição de aulas não está disponível agora.</Text>
              <Text>A gravação não começou e nada foi cobrado. Tente de novo mais tarde.</Text>
            </Card>
          ) : null}
          {issue ? <Text variant="caption">{issue}</Text> : null}
          <Button label={starting ? "Preparando…" : "Começar a gravar"} disabled={!ready || starting} onPress={() => void start()} />
          <ErrorText>
            {create.isError && !noTranscriber && createCode !== "consent_required" ? createErrorText(create.error, timezone) : null}
          </ErrorText>
        </>
      ) : (
        <Card style={styles.box} accessibilityRole="alert">
          <Text variant="heading">Este navegador não consegue gravar áudio.</Text>
          <Text>Abra o app em um navegador atualizado, em endereço seguro (https), ou use o aplicativo no celular.</Text>
        </Card>
      )}
    </Screen>
  );
}

function AuthorizationCheck({ checked, onToggle }: { checked: boolean; onToggle: () => void }) {
  const { colors } = useTheme();
  const Icon = checked ? SquareCheck : Square;
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      accessibilityLabel={AUTHORIZATION}
      onPress={onToggle}
      style={styles.check}
    >
      <Icon size={24} color={colors.ink} />
      <Text style={styles.checkText}>{AUTHORIZATION}</Text>
    </Pressable>
  );
}

function PermissionDenied({ canAskAgain }: { canAskAgain: boolean }) {
  const web = Platform.OS === "web";
  return (
    <Card style={styles.box} accessibilityRole="alert">
      <Text>
        {web
          ? "Sem a permissão do microfone não dá para gravar. Libere o microfone para este site nas permissões do navegador (ícone ao lado do endereço) e tente de novo."
          : "Sem a permissão do microfone não dá para gravar. Libere o microfone para este app nos ajustes do aparelho e tente de novo."}
      </Text>
      {!web && !canAskAgain ? (
        <Button label="Abrir ajustes" variant="ghost" onPress={() => void Linking.openSettings()} />
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
  box: { gap: tokens.space.sm },
  check: { flexDirection: "row", gap: tokens.space.sm, minHeight: tokens.touch.min, alignItems: "flex-start" },
  checkText: { flex: 1 },
});
