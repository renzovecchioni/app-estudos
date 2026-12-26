import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { Button } from "@/ui/Button";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { AiBadge } from "./AiBadge";

type Props = {
  role: "user" | "assistant";
  /** Sempre texto puro: sem HTML, sem Markdown e sem link, tanto do aluno quanto da IA. */
  content: string;
  /** Embaixo do texto (fontes usadas, aviso de resposta cortada). */
  children?: ReactNode;
};

/** Uma mensagem da conversa. A da IA leva o selo "Gerado por IA"; a do aluno vai à direita. */
export function TutorBubble({ role, content, children }: Props) {
  const { colors } = useTheme();
  const mine = role === "user";
  return (
    <View style={[styles.row, mine ? styles.mine : styles.theirs]}>
      <View
        style={[
          styles.bubble,
          mine ? { backgroundColor: colors.pastel.blue } : { backgroundColor: colors.surface },
        ]}
      >
        {mine ? null : <AiBadge />}
        <Text selectable tone={mine ? "onPastel" : "ink"}>
          {content}
        </Text>
        {children}
      </View>
    </View>
  );
}

export const VERIFYING_TEXT = "Verificando se a mensagem chegou…";

type PendingProps = {
  content: string;
  state: "sending" | "verifying" | "failed";
  error: string | null;
  /** Só com `failed`. */
  onRetry: () => void;
  onEdit: () => void;
};

/** Minha mensagem que a IA ainda não respondeu. O estado vai em texto, nunca só pela cor. */
export function PendingBubble({ content, state, error, onRetry, onEdit }: PendingProps) {
  const { colors } = useTheme();
  const failed = state === "failed";
  return (
    <View style={[styles.row, styles.mine]}>
      <View style={[styles.bubble, { backgroundColor: colors.pastel.blue }]}>
        <Text selectable tone="onPastel">
          {content}
        </Text>
        {state === "verifying" ? (
          // Região viva: o leitor de tela anuncia que o app está conferindo, e não há botão de reenvio.
          <View accessible accessibilityLabel={VERIFYING_TEXT} accessibilityLiveRegion="polite" style={styles.actions}>
            <Text variant="label" tone="onPastel">
              {VERIFYING_TEXT}
            </Text>
            <Text variant="caption" tone="onPastelMuted">
              A resposta ainda pode chegar. Não precisa enviar de novo.
            </Text>
          </View>
        ) : (
          <Text variant="label" tone="onPastelMuted">
            {failed ? "Não enviada" : "Enviando…"}
          </Text>
        )}
        {failed ? (
          <>
            {error ? (
              <Text accessibilityRole="alert" variant="label" tone="onPastel">
                {error}
              </Text>
            ) : null}
            <View style={styles.actions}>
              <Button label="Tentar de novo" onPress={onRetry} />
              <Button label="Editar mensagem" variant="ghost" onPress={onEdit} />
            </View>
          </>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { paddingVertical: tokens.space.xs },
  mine: { alignItems: "flex-end" },
  theirs: { alignItems: "flex-start" },
  bubble: {
    maxWidth: "92%",
    gap: tokens.space.sm,
    padding: tokens.space.md,
    borderRadius: tokens.radius.card,
  },
  actions: { gap: tokens.space.sm },
});
