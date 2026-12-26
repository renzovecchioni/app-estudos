import { useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";

import { useMaterials } from "@/api/materials";
import type { Material } from "@/api/types";
import { Button } from "@/ui/Button";
import { Chip } from "@/ui/Chip";
import { ErrorState } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

/** O servidor aceita até 3 materiais por mensagem (`ai/context.py::MAX_MATERIALS`). */
export const MAX_SUPPORT_MATERIALS = 3;

/** Só nota e PDF entram no contexto do Tutor (texto, ou texto extraído do PDF). */
const usable = (m: Material) => m.kind === "note" || m.kind === "pdf";

type Props = {
  /** Matéria da conversa. Sem ela não há o que listar. */
  subjectId: string | null;
  subjectName: string | null;
  selected: string[];
  onChange: (ids: string[]) => void;
  /** O consentimento tem `use_history` ligado (nunca para menor restrito). */
  historyOn: boolean;
  onOpenPrivacy: () => void;
};

/**
 * O contexto da conversa: a matéria (escolhida ao abrir a conversa), o histórico de erros (só quando o
 * aluno o ligou em Privacidade: não há chave por mensagem, vale o consentimento) e até 3 materiais de apoio
 * da própria matéria, notas ou PDFs. Os escolhidos vão em `material_ids` a cada mensagem.
 */
export function MaterialPicker({ subjectId, subjectName, selected, onChange, historyOn, onOpenPrivacy }: Props) {
  const [open, setOpen] = useState(false);
  const materials = useMaterials(subjectId ?? "", { enabled: open && !!subjectId });
  const options = useMemo(() => (materials.data ?? []).filter(usable), [materials.data]);

  // Material que sumiu da biblioteca (apagado em outro aparelho) sai da escolha: o servidor responderia 404.
  const loadedIds = materials.data ? new Set(options.map((m) => m.id)) : null;
  useEffect(() => {
    if (!loadedIds) return;
    const kept = selected.filter((id) => loadedIds.has(id));
    if (kept.length !== selected.length) onChange(kept);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [materials.data]);

  const full = selected.length >= MAX_SUPPORT_MATERIALS;
  const toggle = (id: string) =>
    onChange(selected.includes(id) ? selected.filter((x) => x !== id) : full ? selected : [...selected, id]);

  if (!subjectId) {
    return (
      <Text variant="caption" style={styles.pad}>
        Sem matéria, o Tutor não usa material de apoio nem o histórico. Escolha uma matéria ao abrir a conversa.
      </Text>
    );
  }
  return (
    <View style={styles.wrap}>
      <Text variant="label">{`Matéria: ${subjectName ?? "escolhida"}`}</Text>
      {historyOn ? (
        <View style={styles.row}>
          <Text variant="caption" style={styles.grow}>
            Seu histórico de erros desta matéria ajuda nas respostas.
          </Text>
          <Button label="Ajustar em Privacidade" variant="ghost" onPress={onOpenPrivacy} />
        </View>
      ) : null}
      <Button
        label={`Material de apoio (${selected.length})`}
        variant="ghost"
        accessibilityLabel={`Material de apoio, ${selected.length} escolhidos`}
        onPress={() => setOpen((v) => !v)}
      />
      {open ? (
        <View style={styles.wrap}>
          {materials.isError ? <ErrorState onRetry={() => materials.refetch()} /> : null}
          {materials.isPending && !materials.isError ? <Text variant="caption">Carregando materiais…</Text> : null}
          {materials.data && options.length === 0 ? (
            <Text variant="caption">Esta matéria ainda não tem notas nem PDFs na biblioteca.</Text>
          ) : null}
          <View style={styles.chips}>
            {options.map((m) => {
              const on = selected.includes(m.id);
              return (
                <Chip
                  key={m.id}
                  label={`${on ? "✓ " : ""}${m.title}${m.kind === "pdf" ? " (PDF)" : ""}`}
                  accessibilityLabel={`Material ${m.title}`}
                  active={on}
                  disabled={full && !on}
                  onPress={() => toggle(m.id)}
                />
              );
            })}
          </View>
          <Text variant="caption">{`${selected.length} de ${MAX_SUPPORT_MATERIALS} materiais`}</Text>
          {full ? <Text variant="caption">{`No máximo ${MAX_SUPPORT_MATERIALS} materiais por mensagem.`}</Text> : null}
        </View>
      ) : selected.length > 0 ? (
        <Text variant="caption">{`${selected.length} de ${MAX_SUPPORT_MATERIALS} materiais`}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.sm, paddingHorizontal: tokens.space.md },
  pad: { paddingHorizontal: tokens.space.md },
  row: { flexDirection: "row", alignItems: "center", gap: tokens.space.sm },
  grow: { flex: 1 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
});
