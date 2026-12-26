import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { aiCodeText, flattenTranscript, useTranscript } from "@/api/ai";
import { formatDateTimeIn } from "@/lib/date";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { SaveRecordingSheet } from "./SaveRecordingSheet";
import { TranscriptView } from "./TranscriptView";

type Props = {
  id: string;
  subjectId: string;
  /** Quando o servidor apaga a gravação, com a transcrição. */
  deleteAfter: string | null;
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
 * A gravação que falhou. A transcrição que já ficou pronta continua no servidor, é mostrada e pode ser salva na
 * matéria: pode ser a única cópia de uma aula que não se repete, e vence no prazo de guarda como a gravação.
 * O conselho de apagar só vale quando não há nada a ler.
 */
export function RecordingFailed({
  id,
  subjectId,
  deleteAfter,
  errorCode,
  retryable,
  retrying,
  retryError,
  onRetry,
  timezone,
}: Props) {
  const transcript = useTranscript(id, true);
  const [saving, setSaving] = useState(false);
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
          Esta falha se repete: não adianta tentar de novo. A transcrição da aula ficou pronta e está logo abaixo.
        </Text>
      ) : (
        <Text variant="caption">Esta falha se repete: não adianta tentar de novo. Apague a gravação e grave outra vez.</Text>
      )}
      <ErrorText>{retryError}</ErrorText>
      {hasTranscript ? (
        <>
          <Text variant="caption">
            {`A transcrição será apagada junto com a gravação ${deleteAfter ? `em ${formatDateTimeIn(deleteAfter, timezone)}` : "no fim do prazo de guarda"}, ou antes, se você apagar a gravação. Salve-a na matéria para ficar com ela.`}
            {retryable ? " Cada gravação é salva uma vez por matéria: se depois o resumo der certo, ele terá de ir para outra." : null}
          </Text>
          <Button label="Salvar transcrição" variant={retryable ? "ghost" : undefined} onPress={() => setSaving(true)} />
          <TranscriptView recordingId={id} timezone={timezone} />
          <SaveRecordingSheet
            visible={saving}
            onClose={() => setSaving(false)}
            recordingId={id}
            output={null}
            subjectId={subjectId}
            timezone={timezone}
          />
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: tokens.space.md },
});
