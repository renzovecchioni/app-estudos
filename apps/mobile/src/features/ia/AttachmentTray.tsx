import { Platform, StyleSheet, View } from "react-native";

import { AttachmentRow } from "@/features/rede/AttachmentsSection";
import type { useAttachments } from "@/features/rede/useAttachments";
import { pickImage, pickPdf, pickPhoto } from "@/lib/upload";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { MAX_TUTOR_IMAGES, MAX_TUTOR_PDFS, attachmentCounts } from "./attachments";

type Props = { attachments: ReturnType<typeof useAttachments> };

/**
 * Anexos da mensagem do Tutor: até 3 imagens e 1 PDF. No celular: câmera e galeria; na web só o seletor de
 * arquivos (não há câmera). Cada arquivo sobe sozinho e só depois vai na mensagem por `file_ids`.
 */
export function AttachmentTray({ attachments }: Props) {
  const { items, add, retry, remove, pickError } = attachments;
  const { images, pdfs } = attachmentCounts(items);
  const imagesFull = images >= MAX_TUTOR_IMAGES;
  const pdfFull = pdfs >= MAX_TUTOR_PDFS;
  const web = Platform.OS === "web";
  return (
    <View style={styles.wrap}>
      {items.map((item) => (
        <AttachmentRow key={item.key} item={item} onRetry={() => retry(item.key)} onRemove={() => remove(item.key)} />
      ))}
      <View style={styles.buttons}>
        {web ? (
          <Button label="Escolher imagem" variant="ghost" disabled={imagesFull} onPress={() => void add(pickImage)} />
        ) : (
          <>
            <Button label="Tirar foto" variant="ghost" disabled={imagesFull} onPress={() => void add(pickPhoto)} />
            <Button label="Escolher da galeria" variant="ghost" disabled={imagesFull} onPress={() => void add(pickImage)} />
          </>
        )}
        <Button label="Anexar PDF" variant="ghost" disabled={pdfFull} onPress={() => void add(pickPdf)} />
      </View>
      <Text variant="caption">{`Imagens ${images}/${MAX_TUTOR_IMAGES} · PDF ${pdfs}/${MAX_TUTOR_PDFS}`}</Text>
      <ErrorText>{pickError}</ErrorText>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.sm, paddingHorizontal: tokens.space.md },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
});
