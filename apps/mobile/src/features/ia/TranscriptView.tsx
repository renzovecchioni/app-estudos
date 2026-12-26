import { TriangleAlert } from "lucide-react-native";
import { StyleSheet, View } from "react-native";

import { aiErrorMessage, flattenTranscript, useTranscript } from "@/api/ai";
import type { TranscriptSegment } from "@/api/types";
import { Button } from "@/ui/Button";
import { ErrorState } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { formatElapsed } from "./recording";
import { segmentLabel } from "./recordingText";

type Props = { recordingId: string; timezone?: string };

/**
 * A transcrição, trecho a trecho, com o texto exatamente como o servidor o guardou. Trecho de baixa
 * confiança NUNCA some nem é corrigido: ganha a marca "Baixa confiança" (ícone e texto) e um pedido de
 * conferência no áudio. As páginas seguintes vêm sob pedido ("Carregar mais trechos").
 */
export function TranscriptView({ recordingId, timezone }: Props) {
  const query = useTranscript(recordingId, true);
  const segments = flattenTranscript(query.data);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;
  if (query.isError && segments.length === 0)
    return <ErrorState message={aiErrorMessage(query.error, { timezone }).text} onRetry={() => query.refetch()} />;
  if (query.isPending) return <Text accessibilityLiveRegion="polite">Carregando a transcrição…</Text>;
  if (segments.length === 0)
    return <Text tone="muted">Esta gravação não tem trechos transcritos.</Text>;

  const doubtful = segments.filter((s) => s.low_confidence).length;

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

export function Segment({ segment }: { segment: TranscriptSegment }) {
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
  segment: { gap: tokens.space.xs, padding: tokens.space.sm, borderRadius: tokens.radius.option },
  flag: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: tokens.space.xs },
});
