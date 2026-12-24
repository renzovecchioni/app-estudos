import { useRef } from "react";
import { Image, StyleSheet, View } from "react-native";

import { pickImage } from "@/lib/upload";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import type { useAttachments } from "@/features/rede/useAttachments";

type Props = { attachments: ReturnType<typeof useAttachments> };

/**
 * Imagem opcional da comunidade (uma só). Reaproveita o envio dos anexos da Rede: sobe na hora, e
 * remover ou cancelar apaga o arquivo no servidor. Quem não pode enviar imagem nem vê este campo
 * (a decisão é de quem monta o formulário).
 */
export function CommunityImageField({ attachments }: Props) {
  const { items, add, retry, remove, pickError } = attachments;
  const item = items[0];
  // Dois toques seguidos no seletor: o segundo não abre outro enquanto o primeiro não termina.
  const busy = useRef(false);

  async function choose() {
    if (busy.current) return;
    busy.current = true;
    try {
      await add(pickImage);
    } finally {
      busy.current = false;
    }
  }

  return (
    <View style={styles.wrap}>
      <Text variant="label">Imagem (opcional)</Text>
      {item ? (
        <View style={styles.row}>
          <Image
            accessible
            accessibilityLabel={`Miniatura de ${item.name}`}
            source={{ uri: item.picked.uri }}
            style={styles.thumb}
          />
          <View style={styles.info}>
            <Text numberOfLines={1}>{item.name}</Text>
            {item.status === "uploading" ? <Text variant="caption">Enviando…</Text> : null}
            {item.status === "done" ? <Text variant="caption">Enviado</Text> : null}
            {item.status === "failed" ? <ErrorText>{`Falhou: ${item.error ?? ""}`}</ErrorText> : null}
          </View>
        </View>
      ) : null}
      <View style={styles.actions}>
        {item ? (
          <>
            {item.status === "failed" ? (
              <Button label="Tentar de novo" variant="ghost" onPress={() => retry(item.key)} />
            ) : null}
            <Button label="Remover imagem" variant="ghost" onPress={() => remove(item.key)} />
          </>
        ) : (
          <Button label="Escolher imagem" variant="ghost" onPress={() => void choose()} />
        )}
      </View>
      <ErrorText>{pickError}</ErrorText>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.sm },
  row: { flexDirection: "row", alignItems: "center", gap: tokens.space.md },
  thumb: { width: 56, height: 56, borderRadius: tokens.radius.option },
  info: { flex: 1, gap: tokens.space.xs },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
});
