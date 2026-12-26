import { StyleSheet, View } from "react-native";

import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import type { RecorderState } from "./recording";
import type { CancelStep } from "./useLessonRecorder";

type Props = {
  state: RecorderState;
  /** Abrindo o microfone: nada a tocar ainda. */
  starting: boolean;
  /** Há áudio local que ainda pode ser enviado. */
  canRetry: boolean;
  cancelStep: CancelStep;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
  onRetry: () => void;
  onAskCancel: () => void;
  onKeep: () => void;
  onDiscard: () => void;
  onLeave: () => void;
};

const KEEP_LABEL: Partial<Record<RecorderState, string>> = {
  recording: "Continuar gravando",
  uploading: "Continuar enviando",
};

/** Só os botões que valem agora. Cancelar sempre pergunta antes, sem parar a gravação. */
export function RecorderControls(p: Props) {
  if (p.starting || p.state === "uploaded" || p.cancelStep === "done") return null;

  if (p.cancelStep === "confirm") {
    return (
      <View style={styles.wrap} accessibilityRole="alert">
        <Text variant="label">A gravação e as notas serão descartadas. Não dá para desfazer.</Text>
        <Button label={KEEP_LABEL[p.state] ?? "Voltar à gravação"} onPress={p.onKeep} />
        <Button label="Descartar gravação" variant="ghost" onPress={p.onDiscard} />
      </View>
    );
  }
  if (p.cancelStep === "deleting") return <Text>Descartando…</Text>;
  if (p.cancelStep === "failed") {
    return (
      <View style={styles.wrap}>
        <ErrorText>
          O áudio foi descartado deste aparelho. Não foi possível apagar o cadastro no servidor. Confira a conexão.
        </ErrorText>
        <Button label="Tentar apagar de novo" onPress={p.onDiscard} />
        <Button label="Sair assim mesmo" variant="ghost" onPress={p.onLeave} />
      </View>
    );
  }

  const listening = p.state === "recording" || p.state === "paused";
  return (
    <View style={styles.wrap}>
      {p.state === "idle" ? <Button label="Tentar gravar" onPress={p.onStart} /> : null}
      {listening ? <Button label="Parar e enviar" onPress={p.onStop} /> : null}
      {p.state === "recording" ? <Button label="Pausar" variant="ghost" onPress={p.onPause} /> : null}
      {p.state === "paused" ? <Button label="Retomar" variant="ghost" onPress={p.onResume} /> : null}
      {p.state === "failed" && p.canRetry ? <Button label="Tentar de novo" onPress={p.onRetry} /> : null}
      <Button label="Cancelar gravação" variant="ghost" onPress={p.onAskCancel} />
    </View>
  );
}

const styles = StyleSheet.create({ wrap: { gap: tokens.space.sm } });
