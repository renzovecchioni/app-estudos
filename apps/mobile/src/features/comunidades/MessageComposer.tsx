import { StyleSheet, TextInput, View } from "react-native";

import { Button } from "@/ui/Button";
import { Text } from "@/ui/Text";
import { useTheme, useThemedStyles, type Colors } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import type { ReplyTarget } from "./useOutbox";

export const MESSAGE_MAX = 2000;

type Props = {
  text: string;
  onChangeText: (text: string) => void;
  replyTo: ReplyTarget | null;
  onCancelReply: () => void;
  /** Por que não posso escrever; `null` se posso. */
  blockedReason: string | null;
  sending: boolean;
  onSend: (body: string) => void;
};

/** Campo de envio. Quem só lê o vê desabilitado, com o motivo. */
export function MessageComposer(props: Props) {
  const { text, onChangeText, replyTo, onCancelReply, blockedReason, sending, onSend } = props;
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const body = text.trim();
  // Como a API: sem os espaços das pontas e por caractere (um emoji não conta dois).
  const length = [...body].length;
  const over = length > MESSAGE_MAX;
  const blocked = blockedReason !== null;

  return (
    <View style={styles.box}>
      {blocked ? <Text tone="muted">{blockedReason}</Text> : null}
      {replyTo && !blocked ? (
        <View style={styles.row}>
          <Text variant="label" numberOfLines={1} style={styles.grow}>
            {`Respondendo a ${replyTo.name}`}
          </Text>
          <Button label="Cancelar" accessibilityLabel="Cancelar resposta" variant="ghost" onPress={onCancelReply} />
        </View>
      ) : null}
      <TextInput
        accessibilityLabel="Escreva uma mensagem"
        accessibilityState={{ disabled: blocked }}
        editable={!blocked}
        multiline
        value={text}
        onChangeText={onChangeText}
        placeholder="Escreva uma mensagem"
        placeholderTextColor={colors.muted}
        style={styles.input}
      />
      <View style={styles.row}>
        <Text variant="caption" style={[styles.grow, over && styles.over]}>
          {`${length}/${MESSAGE_MAX}${over ? " (acima do limite)" : ""}`}
        </Text>
        <Button label="Enviar" disabled={blocked || sending || !body || over} onPress={() => onSend(body)} />
      </View>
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
      maxHeight: 120, // um texto longo rola dentro do campo em vez de cobrir a conversa
      borderRadius: tokens.radius.option,
      backgroundColor: c.surface,
      paddingHorizontal: tokens.space.md,
      paddingVertical: tokens.space.sm,
      fontFamily: tokens.font.body,
      fontSize: 16,
      color: c.ink,
    },
  });
