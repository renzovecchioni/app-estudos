import { FileText, X } from "lucide-react-native";
import { Image, Pressable, StyleSheet, View } from "react-native";

import { pickImage, pickPdf } from "@/lib/upload";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { useTheme, useThemedStyles, type Colors } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { MAX_ATTACHMENTS, type AttachmentItem } from "./composer";
import type { useAttachments } from "./useAttachments";

type Props = {
  attachments: ReturnType<typeof useAttachments>;
  /** `false` para quem não pode enviar imagem (menor restrito em canal): só PDF. */
  allowImage?: boolean;
};

export function AttachmentRow({ item, onRetry, onRemove }: { item: AttachmentItem; onRetry: () => void; onRemove: () => void }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const isImage = item.mime.startsWith("image/");
  return (
    <View style={styles.row}>
      {isImage ? (
        <Image accessible accessibilityLabel={`Miniatura de ${item.name}`} source={{ uri: item.picked.uri }} style={styles.thumb} />
      ) : (
        <View style={styles.thumb} accessibilityLabel={`Arquivo PDF ${item.name}`} accessible>
          <FileText size={24} color={colors.ink} />
        </View>
      )}
      <View style={styles.info}>
        <Text numberOfLines={1}>{item.name}</Text>
        {item.status === "uploading" ? <Text variant="caption">Enviando…</Text> : null}
        {item.status === "done" ? <Text variant="caption">Enviado</Text> : null}
        {item.status === "failed" ? <ErrorText>{`Falhou: ${item.error ?? ""}`}</ErrorText> : null}
        {item.status === "failed" ? (
          <Button
            label="Tentar de novo"
            accessibilityLabel={`Tentar de novo: ${item.name}`}
            variant="ghost"
            onPress={onRetry}
          />
        ) : null}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Remover anexo ${item.name}`}
        onPress={onRemove}
        style={styles.remove}
      >
        <X size={20} color={colors.ink} />
      </Pressable>
    </View>
  );
}

/** Até 4 anexos (PNG, JPEG, WebP ou PDF); cada um sobe sozinho e pode ser removido antes de publicar. */
export function AttachmentsSection({ attachments, allowImage = true }: Props) {
  const styles = useThemedStyles(makeStyles);
  const { items, full, add, retry, remove, pickError } = attachments;
  return (
    <View style={styles.wrap}>
      <Text variant="label">{`Anexos (até ${MAX_ATTACHMENTS})`}</Text>
      {items.map((item) => (
        <AttachmentRow key={item.key} item={item} onRetry={() => retry(item.key)} onRemove={() => remove(item.key)} />
      ))}
      <View style={styles.buttons}>
        {allowImage ? (
          <Button label="Anexar imagem" variant="ghost" disabled={full} onPress={() => void add(pickImage)} />
        ) : null}
        <Button label="Anexar PDF" variant="ghost" disabled={full} onPress={() => void add(pickPdf)} />
      </View>
      {full ? <Text variant="caption">{`Máximo de ${MAX_ATTACHMENTS} anexos`}</Text> : null}
      <ErrorText>{pickError}</ErrorText>
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    wrap: { gap: tokens.space.sm },
    buttons: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: tokens.space.md,
      backgroundColor: c.surface,
      borderRadius: tokens.radius.option,
      padding: tokens.space.sm,
    },
    thumb: {
      width: 56,
      height: 56,
      borderRadius: tokens.radius.option,
      backgroundColor: c.background,
      alignItems: "center",
      justifyContent: "center",
    },
    info: { flex: 1, gap: tokens.space.xs },
    remove: { width: tokens.touch.min, height: tokens.touch.min, alignItems: "center", justifyContent: "center" },
  });
