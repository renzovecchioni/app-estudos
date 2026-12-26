import { useEffect } from "react";
import { StyleSheet } from "react-native";

import { aiErrorMessage, flattenTranscript, useTranscript } from "@/api/ai";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { ErrorState } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { segmentLabel } from "./recordingText";
import { Segment } from "./TranscriptView";

type Props = {
  recordingId: string;
  /** Índices (do servidor) dos trechos que sustentam o item. */
  refs: number[];
  onClose: () => void;
  timezone?: string;
};

/**
 * Os trechos que um item do resumo cita, logo abaixo do próprio item (assim aparecem onde o aluno tocou,
 * sem trocar de aba nem rolar a tela). Um trecho pode estar numa página ainda não lida: lê as seguintes até
 * achá-lo. Se uma página falha, PARA: repetir sozinho só martelaria o servidor (em 4xx o TanStack não espera
 * nada entre as tentativas); o botão é a nova tentativa, uma por toque.
 */
export function CitedSegments({ recordingId, refs, onClose, timezone }: Props) {
  const query = useTranscript(recordingId, true);
  const segments = flattenTranscript(query.data);
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query;
  const byIdx = new Map(segments.map((s) => [s.idx, s]));
  const missing = refs.filter((idx) => !byIdx.has(idx));

  useEffect(() => {
    if (missing.length > 0 && hasNextPage && !isFetchingNextPage && !isFetchNextPageError)
      void fetchNextPage({ cancelRefetch: false });
  }, [missing.length, segments.length, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  const loading = missing.length > 0 && !isFetchNextPageError && (hasNextPage || isFetchingNextPage || query.isPending);
  const stuck = missing.length > 0 && isFetchNextPageError && hasNextPage;

  return (
    <Card style={styles.card} testID="cited-segments">
      <Text variant="heading">Trechos citados pelo item</Text>
      {query.isError && segments.length === 0 ? (
        <ErrorState message={aiErrorMessage(query.error, { timezone }).text} onRetry={() => query.refetch()} />
      ) : (
        refs.map((idx) => {
          const segment = byIdx.get(idx);
          if (segment) return <Segment key={idx} segment={segment} />;
          if (loading) return <Text key={idx} variant="caption">{`${segmentLabel(idx)}: carregando…`}</Text>;
          if (stuck)
            return (
              <Text key={idx} variant="caption">{`${segmentLabel(idx)} não está disponível agora. Use Carregar mais trechos para tentar de novo.`}</Text>
            );
          return query.isPending ? null : (
            <Text key={idx} variant="caption">{`${segmentLabel(idx)} não está na transcrição.`}</Text>
          );
        })
      )}
      {isFetchNextPageError ? (
        <Text accessibilityRole="alert" variant="label">{`Não foi possível carregar o resto. ${aiErrorMessage(query.error, { timezone }).text}`}</Text>
      ) : null}
      {stuck ? (
        <Button
          label="Carregar mais trechos"
          variant="ghost"
          disabled={isFetchingNextPage}
          onPress={() => void fetchNextPage({ cancelRefetch: false })}
        />
      ) : null}
      <Button label="Fechar trechos citados" variant="ghost" onPress={onClose} />
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: tokens.space.sm },
});
