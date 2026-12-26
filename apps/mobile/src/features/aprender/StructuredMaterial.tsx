import { useState } from "react";
import { StyleSheet, View } from "react-native";

import type { Material } from "@/api/types";
import { ExerciseList } from "@/features/ia/ExerciseList";
import { MindMapTree } from "@/features/ia/MindMapTree";
import { readItems, readMindmap } from "@/features/ia/generation";
import { Button } from "@/ui/Button";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

/** Mapa mental e exercícios guardam JSON em `body`: lido com a mesma regra da prévia da geração. */
function read(material: Material) {
  let value: unknown;
  try {
    value = JSON.parse(material.body ?? "null");
  } catch {
    return null;
  }
  return material.kind === "mindmap" ? readMindmap(value) : readItems(value);
}

/**
 * O conteúdo estruturado de um material de IA, escondido até o toque ("Ver conteúdo") para a lista
 * continuar curta. Reaproveita a árvore e a lista de exercícios da aba IA: as respostas dos exercícios
 * seguem escondidas até cada toque. O JSON nunca vai à tela como texto.
 */
export function StructuredMaterial({ material }: { material: Material }) {
  const [open, setOpen] = useState(false);
  const content = read(material);
  if (!content) return <Text variant="caption">Não foi possível mostrar este conteúdo.</Text>;
  return (
    <View style={styles.wrap}>
      <Button
        label={open ? "Esconder conteúdo" : "Ver conteúdo"}
        variant="ghost"
        expanded={open}
        accessibilityLabel={`${open ? "Esconder" : "Ver"} conteúdo de ${material.title}`}
        onPress={() => setOpen((v) => !v)}
      />
      {open ? (
        Array.isArray(content) ? <ExerciseList items={content} /> : <MindMapTree root={content} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({ wrap: { gap: tokens.space.sm } });
