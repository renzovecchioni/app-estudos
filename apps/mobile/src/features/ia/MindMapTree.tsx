import { ChevronDown, ChevronRight } from "lucide-react-native";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import type { MindmapNodeView } from "./generation";

/** Níveis de recuo desenhados (o servidor limita o mapa a 4 níveis; o resto só não encosta na borda). */
const MAX_INDENT = 6;

/**
 * O mapa mental como árvore de texto que abre e fecha. A raiz e o primeiro nível começam abertos; o
 * resto, fechados. Cada ramo com filhos é um botão cujo estado vai em texto ("recolher", "expandir"),
 * no `accessibilityState.expanded` e no ícone: nunca só no ícone. O rótulo de cada nó é texto puro.
 */
export function MindMapTree({ root }: { root: MindmapNodeView }) {
  return (
    <View accessibilityRole="list" style={styles.tree}>
      <Node node={root} depth={0} />
    </View>
  );
}

function Node({ node, depth }: { node: MindmapNodeView; depth: number }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(depth === 0);
  const branch = node.children.length > 0;
  const Chevron = open ? ChevronDown : ChevronRight;
  const count = `${node.children.length} ${node.children.length === 1 ? "item" : "itens"}`;
  return (
    <View style={{ marginLeft: Math.min(depth, MAX_INDENT) * tokens.space.md }}>
      {branch ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${node.label}, ${open ? "expandido" : "recolhido"}, ${count}. Toque para ${open ? "recolher" : "expandir"}`}
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen((v) => !v)}
          style={styles.row}
        >
          <Chevron size={18} color={colors.ink} />
          <Text variant="label" style={styles.label}>
            {node.label}
          </Text>
          <Text variant="caption">{`${count} · ${open ? "recolher" : "expandir"}`}</Text>
        </Pressable>
      ) : (
        <View style={styles.row}>
          <View style={styles.leaf} />
          <Text style={styles.label}>{node.label}</Text>
        </View>
      )}
      {branch && open ? node.children.map((child, i) => <Node key={i} node={child} depth={depth + 1} />) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  tree: { gap: tokens.space.xs },
  row: { minHeight: tokens.touch.min, flexDirection: "row", alignItems: "center", gap: tokens.space.sm, flexWrap: "wrap" },
  label: { flexShrink: 1 },
  leaf: { width: 18 },
});
