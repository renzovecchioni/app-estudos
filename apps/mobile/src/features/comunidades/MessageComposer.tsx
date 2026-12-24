import { Plus, X } from "lucide-react-native";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";

import type { ChannelOut } from "@/api/types";
import { AttachmentsSection } from "@/features/rede/AttachmentsSection";
import { MAX_ATTACHMENTS } from "@/features/rede/composer";
import type { useAttachments } from "@/features/rede/useAttachments";
import { Button } from "@/ui/Button";
import { Text } from "@/ui/Text";
import { useTheme, useThemedStyles, type Colors } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { MentionPicker } from "./MentionPicker";
import { QuestionPicker } from "./QuestionPicker";
import { insertMention, mentionAt } from "./mentions";
import type { ReplyTarget, SharedQuestion } from "./useOutbox";

export const MESSAGE_MAX = 2000;

type Props = {
  communityId: string;
  channel: ChannelOut;
  meId: string;
  /** Menor restrito não envia imagem: a opção nem aparece. */
  allowImage: boolean;
  attachments: ReturnType<typeof useAttachments>;
  question: SharedQuestion | null;
  onChangeQuestion: (question: SharedQuestion | null) => void;
  text: string;
  onChangeText: (text: string) => void;
  replyTo: ReplyTarget | null;
  onCancelReply: () => void;
  /** Por que não posso escrever; `null` se posso. */
  blockedReason: string | null;
  sending: boolean;
  onSend: (body: string) => void;
};

/** Campo de envio, com anexos, questão e menções. Quem só lê o vê desabilitado, com o motivo. */
export function MessageComposer(props: Props) {
  const { text, onChangeText, replyTo, onCancelReply, blockedReason, sending, onSend } = props;
  const { communityId, channel, meId, allowImage, attachments, question, onChangeQuestion } = props;
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const body = text.trim();
  // Como a API: sem os espaços das pontas e por caractere (um emoji não conta dois).
  const length = [...body].length;
  const over = length > MESSAGE_MAX;
  const blocked = blockedReason !== null;

  const { items } = attachments;
  const [expanded, setExpanded] = useState(false);
  const [picking, setPicking] = useState(false);
  // Com algo escolhido o painel fica aberto e o botão que o abre e fecha não tem o que fazer.
  const pinned = items.length > 0 || question !== null;
  const showExtras = !blocked && (expanded || pinned);
  const uploading = items.some((a) => a.status === "uploading");
  // Enviar sem o que falhou seria perdê-lo em silêncio; o excesso vem de "Editar" com outros já no campo.
  const issue = items.some((a) => a.status === "failed")
    ? "Tente de novo ou remova o anexo que falhou."
    : items.length > MAX_ATTACHMENTS
      ? `Remova anexos: o máximo é ${MAX_ATTACHMENTS} por mensagem.`
      : null;
  const empty = !body && !pinned;

  // Sem evento de seleção (ainda), o cursor está no fim do texto.
  const [selection, setSelection] = useState<number | null>(null);
  const cursor = Math.min(selection ?? text.length, text.length);
  const mention = blocked ? null : mentionAt(text, cursor);
  function pickMention(username: string) {
    const next = insertMention(text, cursor, username);
    onChangeText(next.text);
    setSelection(next.cursor);
  }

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
      {showExtras ? (
        <ScrollView style={styles.extras} contentContainerStyle={styles.extrasContent} keyboardShouldPersistTaps="handled">
          <AttachmentsSection attachments={attachments} allowImage={allowImage} />
          {question ? (
            <View style={styles.question}>
              <View style={styles.grow}>
                <Text variant="caption">Questão para compartilhar</Text>
                <Text numberOfLines={2}>{question.excerpt}</Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Remover questão"
                onPress={() => onChangeQuestion(null)}
                style={styles.icon}
              >
                <X size={20} color={colors.ink} />
              </Pressable>
            </View>
          ) : (
            <Button label="Compartilhar questão" variant="ghost" onPress={() => setPicking(true)} />
          )}
          {issue ? <Text variant="caption">{issue}</Text> : null}
        </ScrollView>
      ) : null}
      {picking && !blocked ? (
        <QuestionPicker
          onClose={() => setPicking(false)}
          onPick={(picked) => {
            onChangeQuestion(picked);
            setPicking(false);
          }}
        />
      ) : null}
      {mention ? (
        <MentionPicker
          communityId={communityId}
          channel={channel}
          meId={meId}
          prefix={mention.prefix}
          onPick={pickMention}
        />
      ) : null}
      <TextInput
        accessibilityLabel="Escreva uma mensagem"
        accessibilityState={{ disabled: blocked }}
        editable={!blocked}
        multiline
        value={text}
        onChangeText={onChangeText}
        onSelectionChange={(e) => setSelection(e.nativeEvent.selection.end)}
        placeholder="Escreva uma mensagem"
        placeholderTextColor={colors.muted}
        style={styles.input}
      />
      <View style={styles.row}>
        {blocked || pinned ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Anexar arquivo ou compartilhar questão"
            accessibilityState={{ expanded }}
            onPress={() => setExpanded(!expanded)}
            style={styles.icon}
          >
            <Plus size={22} color={colors.ink} />
          </Pressable>
        )}
        <Text variant="caption" style={[styles.grow, over && styles.over]}>
          {`${length}/${MESSAGE_MAX}${over ? " (acima do limite)" : ""}`}
        </Text>
        <Button
          label="Enviar"
          disabled={blocked || sending || uploading || issue !== null || empty || over}
          onPress={() => {
            setExpanded(false);
            setSelection(null);
            onSend(body);
          }}
        />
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
    extras: { flexGrow: 0, maxHeight: 220 }, // muitos anexos rolam em vez de cobrir a conversa
    extrasContent: { gap: tokens.space.sm },
    question: {
      flexDirection: "row",
      alignItems: "center",
      gap: tokens.space.sm,
      padding: tokens.space.sm,
      borderRadius: tokens.radius.option,
      backgroundColor: c.surface,
    },
    icon: { width: tokens.touch.min, height: tokens.touch.min, alignItems: "center", justifyContent: "center" },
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
