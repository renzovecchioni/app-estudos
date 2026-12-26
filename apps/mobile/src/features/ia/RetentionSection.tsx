import { StyleSheet, View } from "react-native";

import { aiErrorMessage, useUpdateRecording } from "@/api/ai";
import type { RecordingOut } from "@/api/types";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { retentionText } from "./recordingText";
import { RetentionPicker } from "./RetentionPicker";

/** Por quanto tempo a gravação fica guardada e até quando; trocar o prazo move a data de exclusão. */
export function RetentionSection({ recording, timezone }: { recording: RecordingOut; timezone?: string }) {
  const update = useUpdateRecording(recording.id);
  return (
    <View style={styles.wrap}>
      <Text variant="heading" accessibilityRole="header">
        Retenção
      </Text>
      <Text variant="label" accessibilityLiveRegion="polite">
        {retentionText(recording, timezone)}
      </Text>
      <RetentionPicker
        value={recording.retention_days}
        disabled={update.isPending}
        onChange={(days) => days !== recording.retention_days && update.mutate({ retention_days: days })}
      />
      <ErrorText>{update.isError ? aiErrorMessage(update.error, { timezone }).text : null}</ErrorText>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.sm },
});
