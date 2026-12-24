import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { socialErrorMessage, useReport } from "@/api/social";
import type { ReportReason, ReportTarget } from "@/api/types";
import { Button } from "@/ui/Button";
import { Chip } from "@/ui/Chip";
import { ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

const REASONS: { value: ReportReason; label: string }[] = [
  { value: "spam", label: "Spam" },
  { value: "abuso", label: "Abuso" },
  { value: "inadequado", label: "Conteúdo inadequado" },
  { value: "menor", label: "Menor de idade" },
  { value: "outro", label: "Outro" },
];

export const REPORT_DETAILS_MAX = 500;

const TITLE: Record<ReportTarget, string> = {
  post: "Denunciar publicação",
  comment: "Denunciar comentário",
  user: "Denunciar perfil",
  message: "Denunciar mensagem",
};

type Props = {
  targetType: ReportTarget;
  targetId: string;
  onClose: () => void;
};

/** Denúncia de publicação, comentário, perfil ou mensagem: motivo obrigatório e detalhes opcionais. */
export function ReportForm({ targetType, targetId, onClose }: Props) {
  const report = useReport();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState("");

  if (report.isSuccess) {
    return (
      <View style={styles.box}>
        <Text variant="heading" accessibilityLiveRegion="polite">
          Denúncia enviada
        </Text>
        <Text tone="muted">Recebemos o seu aviso.</Text>
        <Button label="Fechar" onPress={onClose} />
      </View>
    );
  }

  function send() {
    if (!reason || report.isPending) return;
    const text = details.trim();
    report.mutate({
      target_type: targetType,
      target_id: targetId,
      reason,
      ...(text ? { details: text } : {}),
    });
  }

  return (
    <View style={styles.box}>
      <Text variant="heading" accessibilityRole="header">
        {TITLE[targetType]}
      </Text>
      <Text tone="muted">Qual é o problema?</Text>
      <View style={styles.reasons}>
        {REASONS.map((r) => (
          <Chip key={r.value} label={r.label} active={reason === r.value} onPress={() => setReason(r.value)} />
        ))}
      </View>
      <Field
        label="Detalhes (opcional)"
        value={details}
        onChangeText={setDetails}
        maxLength={REPORT_DETAILS_MAX}
        multiline
      />
      <ErrorText>{report.isError ? socialErrorMessage(report.error) : null}</ErrorText>
      <Button label="Enviar denúncia" disabled={!reason || report.isPending} onPress={send} />
      <Button label="Cancelar" variant="ghost" onPress={onClose} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: tokens.space.md },
  reasons: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
});
