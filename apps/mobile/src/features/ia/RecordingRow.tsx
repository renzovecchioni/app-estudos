import { Pressable, StyleSheet, View } from "react-native";

import type { RecordingOut } from "@/api/types";
import { Card } from "@/ui/Card";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { durationText, RECORDING_STATUS_LABEL, retentionText } from "./recordingText";
import { TwoTapButton } from "./TwoTapButton";

type Props = {
  recording: RecordingOut;
  timezone?: string;
  deleting: boolean;
  onOpen: () => void;
  onDelete: () => void;
};

/** Uma gravação na lista: título, estado em texto, duração, retenção, e apagar em dois toques. */
export function RecordingRow({ recording: r, timezone, deleting, onOpen, onDelete }: Props) {
  const duration = durationText(r.duration_ms);
  const status = RECORDING_STATUS_LABEL[r.status];
  return (
    <Card style={styles.card}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Abrir a gravação ${r.title}. ${status}.`}
        onPress={onOpen}
        style={styles.open}
      >
        <Text variant="label">{r.title}</Text>
        <Text variant="caption">{duration ? `${status} · ${duration}` : status}</Text>
        <Text variant="caption">{retentionText(r, timezone)}</Text>
      </Pressable>
      <View style={styles.actions}>
        <TwoTapButton
          label="Apagar"
          confirmLabel="Confirmar exclusão"
          accessibilityLabel={`Apagar a gravação ${r.title}`}
          confirmAccessibilityLabel={`Confirmar a exclusão de ${r.title}`}
          disabled={deleting}
          onConfirm={onDelete}
        />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: tokens.space.sm },
  open: { gap: tokens.space.xs, minHeight: tokens.touch.min, justifyContent: "center" },
  actions: { alignItems: "flex-start" },
});
