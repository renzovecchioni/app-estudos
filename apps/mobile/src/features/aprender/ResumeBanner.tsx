import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { activeSessionKey, useActiveSession, useSubjectCards } from "@/api/learn";
import { clearActive, pauseAtSave } from "@/lib/activeSession";
import { elapsedSeconds } from "@/lib/stopwatch";
import { focusProgress } from "@/lib/focus";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

/** Aviso na aba Aprender: há uma sessão de estudo aberta, pausada no último instante gravado. */
export function ResumeBanner() {
  const router = useRouter();
  const { colors } = useTheme();
  const queryClient = useQueryClient();
  const active = useActiveSession();
  const cards = useSubjectCards();
  const [confirming, setConfirming] = useState(false);

  if (!active.data) return null;
  const snap = pauseAtSave(active.data);
  const subject = cards.data?.find((c) => c.subject_id === snap.subjectId)?.name ?? "Matéria";
  const studied = focusProgress(snap.config, elapsedSeconds(snap.watch, snap.savedAt)).studiedSeconds;

  async function discard() {
    await clearActive();
    setConfirming(false);
    queryClient.setQueryData(activeSessionKey, null);
  }

  return (
    <Card color={colors.pastel.yellow} style={styles.gap}>
      <Text variant="heading" tone="onPastel">
        {`Sessão em andamento · ${subject} · ${Math.floor(studied / 60)} min`}
      </Text>
      {confirming ? (
        <View style={styles.gap}>
          <Text tone="onPastel">Descartar a sessão? O tempo não será salvo.</Text>
          <Button label="Descartar sessão" onPress={discard} />
          <Button label="Cancelar" variant="ghost" onPress={() => setConfirming(false)} />
        </View>
      ) : (
        <View style={styles.gap}>
          <Button
            label="Retomar"
            onPress={() =>
              router.push({
                pathname: "/aprender/[subjectId]/estudar",
                params: { subjectId: snap.subjectId, resume: "1" },
              })
            }
          />
          <Button label="Descartar" variant="ghost" onPress={() => setConfirming(true)} />
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({ gap: { gap: tokens.space.sm } });
