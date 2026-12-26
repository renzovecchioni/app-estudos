import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { aiErrorMessage, flattenGenerations, useAiUsage, useCreateGeneration, useGenerations, useRecording } from "@/api/ai";
import { useSubjectCards } from "@/api/learn";
import { useMe } from "@/api/productivity";
import { KindCard } from "@/features/ia/KindCard";
import { isProviderUnavailable, ProviderBanner } from "@/features/ia/ProviderBanner";
import { SourcePicker } from "@/features/ia/SourcePicker";
import {
  EMPTY_FORM,
  KINDS,
  buildRequest,
  clampCount,
  countChoices,
  hasCount,
  kindTitle,
  statusLabel,
  type CreateForm,
} from "@/features/ia/generation";
import { generationHref, hubHref } from "@/features/ia/routes";
import { useConsentGate } from "@/features/ia/useConsentGate";
import { formatDateTimeIn, relativeTime } from "@/lib/date";
import { formatInt } from "@/lib/format";
import { useRefetchOnFocus } from "@/lib/useRefetchOnFocus";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { Chip } from "@/ui/Chip";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

const KIND_COLORS = ["mint", "blue", "pink", "yellow", "peach", "lilac", "mint"] as const;

export default function CreateScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const me = useMe();
  const timezone = me.data?.timezone;
  const usage = useAiUsage();
  const subjects = useSubjectCards();
  const drafts = useGenerations();
  const create = useCreateGeneration();
  const gate = useConsentGate();
  // O formulário mora aqui e a tela do acompanhamento é EMPILHADA sobre ela: Voltar (ou "Ajustar o
  // pedido") encontra tudo como estava.
  // Vindo de uma aula gravada (`recording_id`), a aula já é a fonte e a matéria dela é a escolhida.
  // Vindo da matéria ("Criar com IA" no painel dela, `subject_id`), a matéria já vem escolhida.
  const { recording_id: fromRecording, subject_id: fromSubject } = useLocalSearchParams<{
    recording_id?: string;
    subject_id?: string;
  }>();
  const [form, setForm] = useState<CreateForm>(() => {
    const base = fromSubject ? { ...EMPTY_FORM, subjectId: fromSubject } : EMPTY_FORM;
    return fromRecording ? { ...base, recordingId: fromRecording, source: "recording" } : base;
  });
  const recordingSubject = useRecording(fromRecording ?? "").data?.subject_id;
  useEffect(() => {
    if (recordingSubject) setForm((f) => (f.subjectId === null ? { ...f, subjectId: recordingSubject } : f));
  }, [recordingSubject]);
  useRefetchOnFocus(usage.refetch);
  useRefetchOnFocus(drafts.refetch);

  const patch = (change: Partial<CreateForm>) => setForm((f) => ({ ...f, ...change }));
  const pickKind = (kind: CreateForm["kind"]) =>
    setForm((f) => ({ ...f, kind, count: kind ? clampCount(kind, f.count) : f.count }));
  // Material e assunto são de uma matéria só: trocar de matéria os descarta.
  const pickSubject = (subjectId: string) =>
    setForm((f) => (f.subjectId === subjectId ? f : { ...f, subjectId, materialIds: [], topicId: null }));

  const built = buildRequest(form);
  const unavailable = isProviderUnavailable(usage.data, usage.error);
  const meter = usage.data?.daily_generations;
  const left = meter ? Math.max(0, meter.limit - meter.used) : null;
  const exhausted = left === 0;

  const createError = create.isError ? aiErrorMessage(create.error, { timezone }) : null;
  useEffect(() => {
    if (createError?.code === "consent_required") gate();
  }, [createError?.code, gate]);
  const draftsError = drafts.isError ? aiErrorMessage(drafts.error, { timezone }) : null;
  useEffect(() => {
    if (draftsError?.code === "consent_required") gate();
  }, [draftsError?.code, gate]);

  // O estado `isPending` só chega no render seguinte: um segundo toque colado no primeiro passaria.
  const inFlight = useRef(false);
  const submit = () => {
    if (!("request" in built) || inFlight.current || unavailable || exhausted) return;
    const { request } = built;
    inFlight.current = true;
    // O pedido guardado para "Tentar de novo" é gravado pelo hook (sobrevive à tela); aqui só se navega.
    create.mutate(
      { request },
      {
        onSettled: () => {
          inFlight.current = false;
        },
        onSuccess: (created) => router.push(generationHref(created.id)),
      },
    );
  };

  const goBack = () => (router.canGoBack() ? router.back() : router.replace(hubHref()));
  const items = flattenGenerations(drafts.data);

  return (
    <Screen scroll>
      <View style={styles.top}>
        <Button label="Voltar" variant="ghost" onPress={goBack} />
      </View>
      <Text variant="title" accessibilityRole="header">
        Criar materiais
      </Text>
      <ProviderBanner usage={usage.data} error={usage.error} />
      <Text tone="muted">
        A IA cria o material a partir da fonte que você escolher. Confira tudo antes de salvar: ela pode errar.
      </Text>

      <Text variant="heading">1. O que criar</Text>
      <View style={styles.kinds}>
        {KINDS.map((info, i) => (
          <KindCard
            key={info.kind}
            info={info}
            color={colors.pastel[KIND_COLORS[i]]}
            selected={form.kind === info.kind}
            onPress={() => pickKind(info.kind)}
          />
        ))}
      </View>

      <Text variant="heading">2. Matéria</Text>
      {subjects.isError ? <ErrorState onRetry={() => subjects.refetch()} /> : null}
      {subjects.data?.length === 0 ? (
        <Text tone="muted">Você ainda não tem matérias. Adicione uma na aba Aprender para criar materiais.</Text>
      ) : null}
      <View style={styles.chips}>
        {subjects.data?.map((c) => (
          <Chip
            key={c.subject_id}
            label={c.name}
            accessibilityLabel={`Matéria ${c.name}`}
            active={c.subject_id === form.subjectId}
            onPress={() => pickSubject(c.subject_id)}
          />
        ))}
      </View>

      {form.subjectId || form.recordingId ? (
        <>
          <Text variant="heading">3. De onde vem</Text>
          <SourcePicker form={form} onChange={patch} />
        </>
      ) : null}

      {hasCount(form.kind) ? (
        <>
          <Text variant="heading">4. Quantos itens</Text>
          <Text variant="caption">Pedir menos itens ajuda quando a IA não consegue devolver tudo de uma vez.</Text>
          <View style={styles.chips}>
            {countChoices(form.kind).map((n) => (
              <Chip
                key={n}
                label={String(n)}
                accessibilityLabel={`Quantidade ${n}`}
                active={form.count === n}
                onPress={() => patch({ count: n })}
              />
            ))}
          </View>
        </>
      ) : null}

      {meter ? (
        exhausted ? (
          <Text accessibilityRole="alert" variant="label">
            {`Você usou as ${formatInt(meter.limit)} criações de hoje. Renova em ${formatDateTimeIn(meter.resets_at, timezone)}.`}
          </Text>
        ) : (
          <View style={styles.quota}>
            <Text variant="label">{`Restam ${formatInt(left!)} de ${formatInt(meter.limit)} criações hoje.`}</Text>
            <Text variant="caption">Esta criação usa 1.</Text>
          </View>
        )
      ) : null}
      {"issue" in built ? <Text variant="caption">{built.issue}</Text> : null}
      <Button
        label="Criar material"
        disabled={!("request" in built) || create.isPending || unavailable || exhausted}
        onPress={submit}
      />
      <ErrorText>{createError && createError.code !== "consent_required" ? createError.text : null}</ErrorText>

      {items.length > 0 ? (
        <View style={styles.drafts}>
          <Text variant="heading" accessibilityRole="header">
            Seus rascunhos
          </Text>
          <Text variant="caption">Ficam guardados por 30 dias. A IA ainda pode estar trabalhando em alguns.</Text>
          {items.map((g) => (
            <Pressable
              key={g.id}
              accessibilityRole="button"
              accessibilityLabel={`${kindTitle(g.kind)}. ${statusLabel(g.status)}. ${relativeTime(g.created_at)}`}
              onPress={() => router.push(generationHref(g.id))}
            >
              <Card style={styles.draft}>
                <Text variant="label">{kindTitle(g.kind)}</Text>
                <Text variant="caption">{`${statusLabel(g.status)} · ${relativeTime(g.created_at)}`}</Text>
              </Card>
            </Pressable>
          ))}
          {drafts.hasNextPage ? (
            <Button
              label="Carregar mais rascunhos"
              variant="ghost"
              disabled={drafts.isFetchingNextPage}
              onPress={() => void drafts.fetchNextPage({ cancelRefetch: false })}
            />
          ) : null}
        </View>
      ) : null}
      {draftsError && draftsError.code !== "consent_required" && items.length === 0 ? (
        <ErrorState message={draftsError.text} onRetry={() => drafts.refetch()} />
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  top: { alignItems: "flex-start" },
  kinds: { gap: tokens.space.sm },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
  quota: { gap: tokens.space.xs },
  drafts: { gap: tokens.space.sm },
  draft: { gap: tokens.space.xs },
});
