import { StyleSheet, TextInput, View } from "react-native";

import { Button } from "@/ui/Button";
import { Text } from "@/ui/Text";
import { useTheme, useThemedStyles, type Colors } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { TUTOR_TEXT_MAX, textLength } from "./tutor";

type Props = {
  text: string;
  onChangeText: (text: string) => void;
  /** Há uma mensagem a caminho ou que falhou: nada novo pode ser enviado antes de resolvê-la. */
  busy: boolean;
  /** Há anexo pronto: dá para enviar mesmo sem texto. */
  hasAttachments?: boolean;
  /** Anexo subindo ou com falha: por que não dá para enviar ainda. */
  blocked?: string | null;
  onSend: (text: string) => void;
};

/**
 * Campo e botão Enviar, desligado sem texto (e sem anexo), acima do limite, com anexo subindo ou enquanto
 * outra mensagem está a caminho.
 */
export function TutorComposer({ text, onChangeText, busy, hasAttachments = false, blocked = null, onSend }: Props) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const body = text.trim();
  const length = textLength(body);
  const over = length > TUTOR_TEXT_MAX;
  return (
    <View style={styles.box}>
      <TextInput
        accessibilityLabel="Escreva sua pergunta"
        multiline
        value={text}
        onChangeText={onChangeText}
        placeholder="Escreva sua pergunta"
        placeholderTextColor={colors.muted}
        style={styles.input}
      />
      <View style={styles.row}>
        <Text variant="caption" style={[styles.grow, over && styles.over]}>
          {`${length}/${TUTOR_TEXT_MAX}${over ? " (acima do limite)" : ""}`}
        </Text>
        <Button
          label="Enviar"
          disabled={busy || !!blocked || (!body && !hasAttachments) || over}
          onPress={() => onSend(body)}
        />
      </View>
      {blocked ? <Text variant="caption">{blocked}</Text> : null}
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    box: {
      gap: tokens.space.sm,
      padding: tokens.space.md,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
    },
    row: { flexDirection: "row", alignItems: "center", gap: tokens.space.sm },
    grow: { flex: 1 },
    over: { color: c.danger },
    input: {
      minHeight: tokens.touch.button,
      maxHeight: 140, // um texto longo rola dentro do campo em vez de cobrir a conversa
      borderRadius: tokens.radius.option,
      backgroundColor: c.surface,
      paddingHorizontal: tokens.space.md,
      paddingVertical: tokens.space.sm,
      fontFamily: tokens.font.body,
      fontSize: 16,
      color: c.ink,
    },
  });
