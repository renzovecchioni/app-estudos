import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import {
  aiErrorMessage,
  isGenerationActive,
  useAiUsage,
  useCreateGeneration,
  useDeleteGeneration,
  useEditGeneration,
  useGeneration,
} from "@/api/ai";
import { ApiError } from "@/api/client";
import { useMe } from "@/api/productivity";
import type { GenerationDetail } from "@/api/types";
import { GenerationEditor } from "@/features/ia/GenerationEditor";
import { GenerationPreview } from "@/features/ia/GenerationPreview";
import { ProviderBanner } from "@/features/ia/ProviderBanner";
import { SourcesUsed } from "@/features/ia/SourcesUsed";
import { TwoTapButton } from "@/features/ia/TwoTapButton";
import { failureText, isReadable, kindTitle, readCards } from "@/features/ia/generation";
import { forgetRequest, recallRequest } from "@/api/generationRequests";
import { createHref, generationHref, hubHref } from "@/features/ia/routes";
import { useConsentGate } from "@/features/ia/useConsentGate";
import { SaveToSubjectSheet } from "@/features/rede/SaveToSubjectSheet";
import { plural } from "@/lib/format";
import { useRefetchOnFocus } from "@/lib/useRefetchOnFocus";
import { Button } from "@/ui/Button";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

const is404 = (error: unknown) => error instanceof ApiError && error.status === 404;

const DISCLAIMER = "A IA pode errar. Confira o material com o seu caderno e o gabarito oficial antes de estudar por ele.";

export default function GenerationScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const { id: rawId } = useLocalSearchParams<{ id: string }>();
  const id = rawId ?? "";
  const me = useMe();
  const timezone = me.data?.timezone;
  const usage = useAiUsage();
  const gate = useConsentGate();
  // Depois de apagar ou cancelar a tela não relê mais a geração (ela some do servidor) nem o intervalo
  // continua: a consulta passa a uma chave desligada.
  const [leaving, setLeaving] = useState(false);
  const query = useGeneration(leaving ? "" : id);
  const { refetch } = query;
  useRefetchOnFocus(
    useCallback((options) => (leaving ? Promise.resolve() : refetch(options)), [leaving, refetch]),
  );
  const create = useCreateGeneration();
  const edit = useEditGeneration(id);
  const remove = useDeleteGeneration();
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);

  const g = query.data;
  // Erro da leitura, com ou sem a geração em cache: o 403 de consentimento no meio do polling também
  // leva ao aceite no hub, e os outros 4xx (a releitura para) viram um aviso com "tentar atualizar".
  const readError = query.isError ? aiErrorMessage(query.error, { timezone }) : null;
  const loadError = readError && !g ? readError : null;
  const retryError = create.isError ? aiErrorMessage(create.error, { timezone }) : null;
  const editError = edit.isError ? aiErrorMessage(edit.error, { timezone }) : null;
  useEffect(() => {
    if ([readError, retryError, editError].some((e) => e?.code === "consent_required")) gate();
  }, [readError?.code, retryError?.code, editError?.code, gate]);

  const goBack = () => (router.canGoBack() ? router.back() : router.replace(hubHref()));
  // O formulário fica embaixo desta tela na pilha (ela é empilhada sobre ele) com as entradas intactas.
  const goToForm = () => (router.canGoBack() ? router.back() : router.replace(createHref()));

  const dropped = () => {
    setLeaving(true);
    forgetRequest(id);
    goBack();
  };
  const removeIt = () =>
    remove.mutate(id, {
      onSuccess: dropped,
      // Já sumiu do servidor (outro aparelho, ou terminou e foi apagada): o objetivo está cumprido.
      onError: (error) => (is404(error) ? dropped() : undefined),
    });
  const removeError = remove.isError && !is404(remove.error) ? aiErrorMessage(remove.error, { timezone }).text : null;

  const request = recallRequest(id);
  const retrying = useRef(false); // `isPending` só chega no render seguinte
  const retry = () => {
    if (!request || retrying.current) return;
    retrying.current = true;
    // O hook guarda o pedido para a nova geração e apaga a falha antiga (mesmo se a tela desmontar).
    create.mutate(
      { request, replaces: id },
      {
        onSettled: () => {
          retrying.current = false;
        },
        onSuccess: (created) => router.replace(generationHref(created.id)),
      },
    );
  };

  let body;
  if (loadError) {
    body = is404(query.error) ? (
      <View style={styles.block}>
        <Text variant="heading">Geração não encontrada</Text>
        <Text tone="muted">Ela pode ter sido apagada em outro aparelho ou ter passado dos 30 dias.</Text>
      </View>
    ) : loadError.code === "consent_required" ? null : (
      <ErrorState message={loadError.text} onRetry={() => refetch()} />
    );
  } else if (!g) {
    body = <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel="Carregando" color={colors.ink} />;
  } else if (isGenerationActive(g.status)) {
    body = (
      <View style={styles.block}>
        <View accessible accessibilityLiveRegion="polite" style={styles.working}>
          <ActivityIndicator color={colors.ink} />
          <Text variant="heading">{g.status === "queued" ? "Na fila…" : "Gerando…"}</Text>
        </View>
        <Text tone="muted">
          Pode levar alguns minutos. Você pode sair desta tela: a criação continua e fica em Seus rascunhos.
        </Text>
        <TwoTapButton label="Cancelar criação" confirmLabel="Confirmar cancelamento" disabled={remove.isPending} onConfirm={removeIt} />
        <ErrorText>{removeError}</ErrorText>
      </View>
    );
  } else if (g.status === "failed") {
    body = (
      <View style={styles.block}>
        <Text variant="heading" accessibilityRole="header">
          Falhou
        </Text>
        <Text accessibilityRole="alert">{failureText(g.error_code, g.kind)}</Text>
        {g.error_code === "consent_required" ? (
          <Button label="Ir aos termos da IA" onPress={() => gate()} />
        ) : request ? (
          <>
            <Text variant="caption">Tentar de novo reenvia o mesmo pedido, sem perder o que você escolheu.</Text>
            <Button label="Tentar de novo" disabled={create.isPending} onPress={retry} />
            <Button label="Ajustar o pedido" variant="ghost" onPress={goToForm} />
          </>
        ) : (
          <>
            <Text variant="caption">Não guardamos as entradas deste pedido neste aparelho. Escolha de novo no formulário.</Text>
            <Button label="Refazer o pedido" onPress={goToForm} />
          </>
        )}
        <ErrorText>{retryError && retryError.code !== "consent_required" ? retryError.text : null}</ErrorText>
        <TwoTapButton label="Apagar" confirmLabel="Confirmar exclusão" disabled={remove.isPending} onConfirm={removeIt} />
        <ErrorText>{removeError}</ErrorText>
      </View>
    );
  } else if (g.status === "cancelled") {
    body = (
      <View style={styles.block}>
        <Text variant="heading">Criação cancelada</Text>
      </View>
    );
  } else if (g.status === "ready" || g.status === "saved") {
    body = (
      <ReadyBody
        g={g}
        editing={editing}
        editPending={edit.isPending}
        editError={editError && editError.code !== "consent_required" ? editError.text : null}
        removePending={remove.isPending}
        removeError={removeError}
        onEdit={() => {
          edit.reset();
          setEditing(true);
        }}
        onSaveEdit={(result) => edit.mutate(result, { onSuccess: () => setEditing(false) })}
        onCancelEdit={() => setEditing(false)}
        onSave={() => setSaving(true)}
        onRemove={removeIt}
      />
    );
  } else {
    body = (
      <View style={styles.block}>
        <Text>Este rascunho está em um estado que esta versão do app não conhece. Atualize o app.</Text>
      </View>
    );
  }

  return (
    <Screen scroll>
      <View style={styles.top}>
        <Button label="Voltar" variant="ghost" onPress={goBack} />
      </View>
      <Text variant="title" accessibilityRole="header">
        {g ? kindTitle(g.kind) : "Material"}
      </Text>
      <ProviderBanner usage={usage.data} error={usage.error} />
      {g && readError && readError.code !== "consent_required" ? (
        <View style={styles.block}>
          <ErrorText>{`Não foi possível atualizar. ${readError.text}`}</ErrorText>
          <Button label="Tentar atualizar" variant="ghost" onPress={() => void refetch()} />
        </View>
      ) : null}
      {body}
      <SaveToSubjectSheet visible={saving} onClose={() => setSaving(false)} source={{ type: "generation", id }} />
    </Screen>
  );
}

type ReadyProps = {
  g: GenerationDetail;
  editing: boolean;
  editPending: boolean;
  editError: string | null;
  removePending: boolean;
  removeError: string | null;
  onEdit: () => void;
  onSaveEdit: (result: Record<string, unknown>) => void;
  onCancelEdit: () => void;
  onSave: () => void;
  onRemove: () => void;
};

/** O rascunho pronto (ou já salvo): prévia, edição, salvar na matéria e apagar. */
function ReadyBody({ g, editing, editPending, editError, removePending, removeError, onEdit, onSaveEdit, onCancelEdit, onSave, onRemove }: ReadyProps) {
  const saved = g.status === "saved";
  const readable = isReadable(g.kind, g.result);
  const cards = g.kind === "flashcards" ? readCards(g.result) : null;
  return (
    <View style={styles.block}>
      {saved ? (
        <View style={styles.block} accessibilityLiveRegion="polite">
          <Text variant="label">Este material já foi salvo na sua biblioteca.</Text>
          {cards ? <Text>{`${plural(cards.length, "cartão foi", "cartões foram")} para os flashcards da matéria.`}</Text> : null}
        </View>
      ) : (
        <Text variant="caption">{DISCLAIMER}</Text>
      )}
      <SourcesUsed sources={g.sources_used} />
      {editing && !saved ? (
        <GenerationEditor kind={g.kind} result={g.result} saving={editPending} error={editError} onSave={onSaveEdit} onCancel={onCancelEdit} />
      ) : (
        <GenerationPreview kind={g.kind} result={g.result} />
      )}
      {!saved && !editing && readable ? <Button label="Editar" variant="ghost" onPress={onEdit} /> : null}
      {!saved ? <Button label="Salvar na matéria" disabled={editing} onPress={onSave} /> : null}
      {!saved && editing ? <Text variant="caption">Salve ou descarte as alterações para guardar o material na matéria.</Text> : null}
      <TwoTapButton label="Apagar rascunho" confirmLabel="Confirmar exclusão" disabled={removePending || editPending} onConfirm={onRemove} />
      <ErrorText>{removeError}</ErrorText>
    </View>
  );
}

const styles = StyleSheet.create({
  top: { alignItems: "flex-start" },
  block: { gap: tokens.space.md },
  working: { flexDirection: "row", alignItems: "center", gap: tokens.space.sm },
});
