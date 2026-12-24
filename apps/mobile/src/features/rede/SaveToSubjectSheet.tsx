import { useEffect } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";

import { useSubjectCards } from "@/api/learn";
import { socialErrorMessage, useSaveToSubject } from "@/api/social";
import { Button } from "@/ui/Button";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

type Source = { type: "post" | "message"; id: string };
/** `postId` é o atalho da Rede para `source: { type: "post" }`. */
type Props = { visible: boolean; onClose: () => void } & ({ postId: string } | { source: Source });

/** Folha para copiar um post ou uma mensagem de canal para a biblioteca de uma matéria. */
export function SaveToSubjectSheet({ visible, onClose, ...from }: Props) {
  const source: Source = "source" in from ? from.source : { type: "post", id: from.postId };
  const isPost = source.type === "post";
  const target = isPost ? { postId: source.id } : { messageId: source.id };
  const { colors } = useTheme();
  const cards = useSubjectCards();
  const save = useSaveToSubject();
  const { reset } = save;

  // Ao fechar, a confirmação ou o erro da última tentativa não deve reaparecer na próxima abertura.
  useEffect(() => {
    if (!visible) reset();
  }, [visible, reset]);

  const savedIn = save.isSuccess
    ? cards.data?.find((c) => c.subject_id === save.variables?.subjectId)?.name
    : undefined;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <Pressable accessibilityLabel="Fechar" style={styles.backdrop} onPress={onClose} />
        <View style={[styles.sheet, { backgroundColor: colors.background }]}>
          <Text variant="heading">Salvar na matéria</Text>
          <Text variant="caption">
            {`Copia esta ${isPost ? "publicação" : "mensagem"} para a biblioteca da matéria que você escolher.`}
          </Text>
          <ScrollView contentContainerStyle={styles.list}>
            {cards.isError ? <ErrorState onRetry={() => cards.refetch()} /> : null}
            {cards.data?.length === 0 ? (
              <Text tone="muted">Você ainda não tem matérias. Adicione uma matéria na aba Aprender para salvar aqui.</Text>
            ) : null}
            {cards.data?.map((c) => (
              <Button
                key={c.subject_id}
                label={c.name}
                variant="ghost"
                accessibilityLabel={`Salvar em ${c.name}`}
                disabled={save.isPending}
                onPress={() => save.mutate({ ...target, subjectId: c.subject_id })}
              />
            ))}
          </ScrollView>
          {savedIn ? (
            <Text variant="label" accessibilityLiveRegion="polite">
              {`Salvo em ${savedIn}`}
            </Text>
          ) : null}
          <ErrorText>{save.isError ? socialErrorMessage(save.error, "save-to-subject") : null}</ErrorText>
          <Button label="Fechar" onPress={onClose} />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: "flex-end" },
  backdrop: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "rgba(0,0,0,0.4)" },
  sheet: {
    maxHeight: "80%",
    gap: tokens.space.md,
    padding: tokens.space.lg,
    borderTopLeftRadius: tokens.radius.card,
    borderTopRightRadius: tokens.radius.card,
  },
  list: { gap: tokens.space.sm },
});
