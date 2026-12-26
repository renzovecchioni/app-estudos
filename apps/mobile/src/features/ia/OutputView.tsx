import { TriangleAlert } from "lucide-react-native";
import { StyleSheet, View } from "react-native";

import type { LessonCard, LessonItem, RecordingOutput } from "@/api/types";
import { Card } from "@/ui/Card";
import { Chip } from "@/ui/Chip";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { ITEM_SECTIONS } from "./lessonOutput";
import { segmentLabel } from "./recordingText";

type Props = {
  output: RecordingOutput;
  /** Abre a transcrição nos trechos que sustentam o item. */
  onOpenSegments: (refs: number[]) => void;
};

/** O resumo da aula, só leitura. Cada item mostra se pede conferência e de quais trechos veio. */
export function OutputView({ output, onOpenSegments }: Props) {
  const filled = ITEM_SECTIONS.filter(({ key }) => output[key].length > 0);
  return (
    <View style={styles.wrap}>
      <Text variant="heading" accessibilityRole="header">
        Resumo
      </Text>
      <Item id="summary" item={output.summary} onOpenSegments={onOpenSegments} />
      {filled.map(({ key, title }) => (
        <View key={key} style={styles.wrap}>
          <Text variant="heading" accessibilityRole="header">
            {title}
          </Text>
          {output[key].map((item, i) => (
            <Item key={i} id={`${key}-${i}`} item={item} onOpenSegments={onOpenSegments} />
          ))}
        </View>
      ))}
      {output.flashcards.length > 0 ? (
        <View style={styles.wrap}>
          <Text variant="heading" accessibilityRole="header">
            Flashcards
          </Text>
          {output.flashcards.map((card, i) => (
            <CardItem key={i} id={`flashcards-${i}`} card={card} onOpenSegments={onOpenSegments} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function Item({ id, item, onOpenSegments }: { id: string; item: LessonItem; onOpenSegments: Props["onOpenSegments"] }) {
  return (
    <Evidence id={id} flagged={item.needs_review} refs={item.refs} onOpenSegments={onOpenSegments}>
      <Text>{item.text}</Text>
    </Evidence>
  );
}

function CardItem({ id, card, onOpenSegments }: { id: string; card: LessonCard; onOpenSegments: Props["onOpenSegments"] }) {
  return (
    <Evidence id={id} flagged={card.needs_review} refs={card.refs} onOpenSegments={onOpenSegments}>
      <Text variant="label">{`Frente: ${card.front}`}</Text>
      <Text>{`Verso: ${card.back}`}</Text>
    </Evidence>
  );
}

/** O conteúdo de um item, a marca "Verificar" (texto e ícone, nunca só cor) e os trechos que o sustentam. */
function Evidence({
  id,
  flagged,
  refs,
  onOpenSegments,
  children,
}: {
  id: string;
  flagged: boolean;
  refs: number[];
  onOpenSegments: Props["onOpenSegments"];
  children: React.ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <Card testID={`item-${id}`} color={flagged ? colors.pastel.yellow : undefined} style={styles.item}>
      {flagged ? (
        <View style={styles.flag} accessible accessibilityLabel="Verificar: a IA não teve certeza deste item">
          <TriangleAlert size={16} color={colors.onPastel} />
          <Text variant="label" tone="onPastel">
            Verificar
          </Text>
          <Text variant="caption" tone="onPastelMuted">
            a IA não teve certeza: confira no áudio
          </Text>
        </View>
      ) : null}
      {children}
      {refs.length > 0 ? (
        <View style={styles.refs}>
          <Text variant="caption" tone={flagged ? "onPastelMuted" : "muted"}>
            Citado em:
          </Text>
          <Chip
            label={refs.map((r) => segmentLabel(r)).join(", ")}
            accessibilityLabel={`Ver ${refs.length === 1 ? "o trecho citado" : "os trechos citados"}: ${refs.map((r) => segmentLabel(r)).join(", ")}`}
            onPress={() => onOpenSegments(refs)}
          />
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.sm },
  item: { gap: tokens.space.sm },
  flag: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: tokens.space.xs },
  refs: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: tokens.space.sm },
});
