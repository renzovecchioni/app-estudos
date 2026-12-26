import { TriangleAlert } from "lucide-react-native";
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";

import { aiErrorMessage, flattenTranscript, useTranscript } from "@/api/ai";
import type { TranscriptSegment } from "@/api/types";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { ErrorState } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { formatElapsed } from "./recording";
import { segmentLabel } from "./recordingText";

type Props = {
  recordingId: string;
  /** Trechos que o aluno abriu a partir de um item do resumo (índices do servidor). */
  cited: number[];
  onClearCited: () => void;
  timezone?: string;
};

/**
 * A transcrição, trecho a trecho, com o texto exatamente como o servidor o guardou. Trecho de baixa
 * confiança NUNCA some nem é corrigido: ganha a marca "Baixa confiança" (ícone e texto) e um pedido de
 * conferência no áudio. Trechos citados por um item do resumo aparecem no topo, e as páginas seguintes
 * são lidas até achá-los.
 */
export function TranscriptView({ recordingId, cited, onClearCited, timezone }: Props) {
  const query = useTranscript(recordingId, true);
  const segments = flattenTranscript(query.data);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;
  const loaded = new Set(segments.map((s) => s.idx));
  const missing = cited.filter((idx) => !loaded.has(idx));

  // Um trecho citado pode estar numa página que ainda não veio: continua lendo até achar ou acabar.
  useEffect(() => {
    if (missing.length > 0 && hasNextPage && !isFetchingNextPage) void fetchNextPage({ cancelRefetch: false });
  }, [missing.length, segments.length, hasNextPage, isFetchingNextPage, fetchNextPage]);

  if (query.isError && segments.length === 0)
    return <ErrorState message={aiErrorMessage(query.error, { timezone }).text} onRetry={() => query.refetch()} />;
  if (query.isPending) return <Text accessibilityLiveRegion="polite">Carregando a transcrição…</Text>;
  if (segments.length === 0)
    return <Text tone="muted">Esta gravação não tem trechos transcritos.</Text>;

  const doubtful = segments.filter((s) => s.low_confidence).length;
  const byIdx = new Map(segments.map((s) => [s.idx, s]));
  const stillLoading = missing.length > 0 && (hasNextPage || isFetchingNextPage);

  return (
    <View style={styles.wrap}>
      <Text variant="heading" accessibilityRole="header">
        Transcrição
      </Text>
      <Text variant="caption">
        O texto vem do áudio, sem correção: pode ter erros. Trechos de baixa confiança vêm marcados e continuam aqui, para
        você conferir no áudio.
      </Text>
      <Text variant="label" accessibilityLiveRegion="polite">
        {doubtful === 0
          ? "Nenhum trecho de baixa confiança."
          : `${doubtful} ${doubtful === 1 ? "trecho de baixa confiança" : "trechos de baixa confiança"}`}
      </Text>

      {cited.length > 0 ? (
        <Card style={styles.cited} testID="cited-segments">
          <Text variant="heading">Trechos citados pelo item</Text>
          {cited.map((idx) => {
            const segment = byIdx.get(idx);
            return segment ? (
              <Segment key={idx} segment={segment} />
            ) : stillLoading ? (
              <Text key={idx} variant="caption">{`${segmentLabel(idx)}: carregando…`}</Text>
            ) : (
              <Text key={idx} variant="caption">{`${segmentLabel(idx)} não está na transcrição.`}</Text>
            );
          })}
          <Button label="Fechar trechos citados" variant="ghost" onPress={onClearCited} />
        </Card>
      ) : null}

      <View style={styles.list}>
        {segments.map((segment) => (
          <Segment key={segment.idx} segment={segment} />
        ))}
      </View>
      {query.isError ? (
        <Text accessibilityRole="alert" variant="label">{`Não foi possível carregar o resto. ${aiErrorMessage(query.error, { timezone }).text}`}</Text>
      ) : null}
      {hasNextPage ? (
        <Button
          label="Carregar mais trechos"
          variant="ghost"
          disabled={isFetchingNextPage}
          onPress={() => void fetchNextPage({ cancelRefetch: false })}
        />
      ) : null}
    </View>
  );
}

function Segment({ segment }: { segment: TranscriptSegment }) {
  const { colors } = useTheme();
  const doubtful = segment.low_confidence;
  return (
    <View
      testID={`segment-${segment.idx}`}
      style={[styles.segment, doubtful && { borderColor: colors.danger, borderWidth: 2, backgroundColor: colors.surface }]}
    >
      <Text variant="caption">{`${segmentLabel(segment.idx)} · ${formatElapsed(segment.start_ms)}`}</Text>
      {doubtful ? (
        <View style={styles.flag} accessible accessibilityLabel="Baixa confiança: confira este trecho no áudio">
          <TriangleAlert size={16} color={colors.danger} />
          <Text variant="label" style={{ color: colors.danger }}>
            Baixa confiança
          </Text>
          <Text variant="caption">confira no áudio</Text>
        </View>
      ) : null}
      <Text>{segment.text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.sm },
  list: { gap: tokens.space.sm },
  cited: { gap: tokens.space.sm },
  segment: { gap: tokens.space.xs, padding: tokens.space.sm, borderRadius: tokens.radius.option },
  flag: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: tokens.space.xs },
});
