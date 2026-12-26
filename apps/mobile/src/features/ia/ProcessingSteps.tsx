import { Check, Circle, CircleDot } from "lucide-react-native";
import { StyleSheet, View } from "react-native";

import type { RecordingStatus } from "@/api/types";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

const STEPS = [
  { status: "queued", label: "Na fila" },
  { status: "transcribing", label: "Transcrevendo" },
  { status: "summarizing", label: "Resumindo" },
  { status: "ready", label: "Pronta para conferir" },
] as const;

/** Etapas do servidor depois do envio. O estado de cada uma está em texto e ícone, não só na cor. */
export function ProcessingSteps({ status }: { status: Exclude<RecordingStatus, "created" | "failed"> }) {
  const { colors } = useTheme();
  const current = STEPS.findIndex((s) => s.status === status);
  return (
    <View style={styles.list}>
      {STEPS.map((step, i) => {
        const done = i < current || status === "ready";
        const word = done ? "concluída" : i === current ? "etapa atual" : "a fazer";
        const Icon = done ? Check : i === current ? CircleDot : Circle;
        return (
          <View key={step.status} accessible accessibilityLabel={`${step.label}: ${word}`} style={styles.row}>
            <Icon size={18} color={done || i === current ? colors.ink : colors.muted} />
            <Text variant={i === current ? "label" : "body"} tone={done || i === current ? "ink" : "muted"}>
              {step.label}
            </Text>
            <Text variant="caption">{word}</Text>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: tokens.space.sm },
  row: { flexDirection: "row", alignItems: "center", gap: tokens.space.sm },
});
