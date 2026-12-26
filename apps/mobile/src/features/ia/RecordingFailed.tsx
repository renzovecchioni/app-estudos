import { StyleSheet, View } from "react-native";

import { aiCodeText, flattenTranscript, useTranscript } from "@/api/ai";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { TranscriptView } from "./TranscriptView";

type Props = {
  id: string;
  errorCode: string | null;
  retryable: boolean;
  retrying: boolean;
  retryError: string | null;
  onRetry: () => void;
  timezone?: string;
};

/** Falhas do resumo que o aluno não resolve aqui: o texto do código ("tente um trecho menor") não serve. */
const OWN_TEXT: Record<string, string> = {
  output_too_long: "O resumo desta aula não foi gerado porque passou do limite de tamanho.",
};

/**
 * A gravação que falhou. A transcrição que já ficou pronta continua no servidor e é mostrada: pode ser a única
 * cópia de uma aula que não se repete. O conselho de apagar só vale quando não há nada a ler.
 */
export function RecordingFailed({ id, errorCode, retryable, retrying, retryError, onRetry, timezone }: Props) {
  const transcript = useTranscript(id, true);
  const hasTranscript = flattenTranscript(transcript.data).length > 0;
  return (
    <View style={styles.block}>
      <Text variant="heading" accessibilityRole="header">
        Falhou
      </Text>
      <Text accessibilityRole="alert">{(errorCode && OWN_TEXT[errorCode]) || aiCodeText(errorCode)}</Text>
      {retryable ? (
        <>
          <Text variant="caption">
            Tentar de novo gasta a cota outra vez. A transcrição que já ficou pronta é reaproveitada, sem cobrar os minutos
            de novo.
          </Text>
          <Button label="Tentar de novo" disabled={retrying} onPress={onRetry} />
        </>
      ) : hasTranscript ? (
        <Text variant="caption">
          Esta falha se repete: não adianta tentar de novo. A transcrição da aula ficou pronta e está logo abaixo; ela só
          sai daqui se você apagar a gravação.
        </Text>
      ) : (
        <Text variant="caption">Esta falha se repete: não adianta tentar de novo. Apague a gravação e grave outra vez.</Text>
      )}
      <ErrorText>{retryError}</ErrorText>
      {hasTranscript ? <TranscriptView recordingId={id} timezone={timezone} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: tokens.space.md },
});
