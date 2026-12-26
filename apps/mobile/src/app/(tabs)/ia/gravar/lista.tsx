import { Mic } from "lucide-react-native";
import { useRouter } from "expo-router";
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";

import { aiErrorMessage, flattenRecordings, useDeleteRecording, useRecordings } from "@/api/ai";
import { useMe } from "@/api/productivity";
import { RecordingRow } from "@/features/ia/RecordingRow";
import { hubHref, recordHref, recordingHref } from "@/features/ia/routes";
import { useConsentGate } from "@/features/ia/useConsentGate";
import { useRefetchOnFocus } from "@/lib/useRefetchOnFocus";
import { Button } from "@/ui/Button";
import { EmptyState } from "@/ui/EmptyState";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

/** As gravações de aula do aluno, da mais nova à mais antiga, com o estado e o prazo de guarda. */
export default function RecordingsScreen() {
  const router = useRouter();
  const me = useMe();
  const timezone = me.data?.timezone;
  const list = useRecordings();
  const remove = useDeleteRecording();
  const gate = useConsentGate();
  useRefetchOnFocus(list.refetch);

  const listError = list.isError ? aiErrorMessage(list.error, { timezone }) : null;
  useEffect(() => {
    if (listError?.code === "consent_required") gate();
  }, [listError?.code, gate]);

  const items = flattenRecordings(list.data);
  const goBack = () => (router.canGoBack() ? router.back() : router.replace(hubHref()));
  const removeError = remove.isError ? aiErrorMessage(remove.error, { timezone }).text : null;

  return (
    <Screen scroll onRefresh={() => list.refetch()}>
      <View style={styles.top}>
        <Button label="Voltar" variant="ghost" onPress={goBack} />
      </View>
      <Text variant="title" accessibilityRole="header">
        Minhas gravações
      </Text>
      <Text variant="caption">
        O áudio, a transcrição e o resumo ficam guardados só pelo prazo escolhido, contado do envio. O que você salvar na
        matéria fica.
      </Text>
      {list.isPending ? <Text accessibilityLiveRegion="polite">Carregando…</Text> : null}
      {listError && items.length === 0 && listError.code !== "consent_required" ? (
        <ErrorState message={listError.text} onRetry={() => list.refetch()} />
      ) : null}
      {list.isSuccess && items.length === 0 ? (
        <EmptyState
          icon={Mic}
          title="Nenhuma gravação ainda"
          message="Grave uma aula para ver aqui a transcrição e o resumo para conferir."
        />
      ) : null}
      {items.map((r) => (
        <RecordingRow
          key={r.id}
          recording={r}
          timezone={timezone}
          deleting={remove.isPending}
          onOpen={() => router.push(recordingHref(r.id))}
          onDelete={() => remove.mutate(r.id)}
        />
      ))}
      <ErrorText>{removeError}</ErrorText>
      {list.hasNextPage ? (
        <Button
          label="Carregar mais gravações"
          variant="ghost"
          disabled={list.isFetchingNextPage}
          onPress={() => void list.fetchNextPage({ cancelRefetch: false })}
        />
      ) : null}
      <Button label="Gravar uma aula" onPress={() => router.push(recordHref())} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  top: { alignItems: "flex-start" },
});
