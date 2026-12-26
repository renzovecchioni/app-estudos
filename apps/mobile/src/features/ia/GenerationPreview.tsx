import { StyleSheet, View } from "react-native";

import type { GenerationKind } from "@/api/types";
import { Card } from "@/ui/Card";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { AiBadge } from "./AiBadge";
import { ExerciseList } from "./ExerciseList";
import { MindMapTree } from "./MindMapTree";
import { readCards, readDocument, readItems, readMindmap } from "./generation";

type Props = { kind: GenerationKind; result: unknown };

/**
 * O resultado da IA em texto puro: nada de HTML, Markdown nem link (cada texto é um `<Text>`). Leva o
 * selo "Gerado por IA" uma vez, em qualquer caso. Lê o resultado como desconhecido: o que faltar ou
 * vier em outro formato é ignorado, e sem nada para mostrar a tela avisa em vez de quebrar.
 */
export function GenerationPreview({ kind, result }: Props) {
  return (
    <View style={styles.wrap}>
      <AiBadge />
      <Body kind={kind} result={result} />
    </View>
  );
}

function Unreadable() {
  return <Text tone="muted">Não foi possível mostrar este resultado. Apague o rascunho e crie outro.</Text>;
}

function Body({ kind, result }: Props) {
  switch (kind) {
    case "flashcards": {
      const cards = readCards(result);
      if (!cards) return <Unreadable />;
      return (
        <View style={styles.list}>
          {cards.map((card, i) => (
            <Card key={i} style={styles.card} testID={`card-${i + 1}`}>
              <Text variant="label" tone="muted">{`Cartão ${i + 1}`}</Text>
              <Text selectable variant="heading">{card.front}</Text>
              <Text selectable>{card.back}</Text>
            </Card>
          ))}
        </View>
      );
    }
    case "mindmap": {
      const root = readMindmap(result);
      return root ? <MindMapTree root={root} /> : <Unreadable />;
    }
    case "exercises":
    case "simulado": {
      const items = readItems(result);
      return items ? <ExerciseList items={items} /> : <Unreadable />;
    }
    default: {
      const doc = readDocument(result);
      if (!doc) return <Unreadable />;
      return (
        <View style={styles.list}>
          {doc.title !== "" ? (
            <Text variant="heading" selectable accessibilityRole="header">
              {doc.title}
            </Text>
          ) : null}
          {doc.sections.map((section, i) => (
            <View key={i} style={styles.section}>
              {section.heading !== "" ? <Text variant="label">{section.heading}</Text> : null}
              {section.text !== "" ? <Text selectable>{section.text}</Text> : null}
            </View>
          ))}
          {doc.checklist.length > 0 ? (
            <View style={styles.section}>
              <Text variant="label">Lista de conferência</Text>
              {doc.checklist.map((item, i) => (
                <View key={i} style={styles.bullet}>
                  <Text>•</Text>
                  <Text selectable style={styles.grow}>
                    {item}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>
      );
    }
  }
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.md },
  list: { gap: tokens.space.md },
  card: { gap: tokens.space.xs },
  section: { gap: tokens.space.xs },
  bullet: { flexDirection: "row", gap: tokens.space.sm },
  grow: { flex: 1 },
});
