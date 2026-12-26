import { useEffect } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";

import { useSubjectCards } from "@/api/learn";
import { aiErrorMessage, useSaveGeneration } from "@/api/ai";
import { socialErrorMessage, useSaveToSubject } from "@/api/social";
import { ApiError } from "@/api/client";
import { Button } from "@/ui/Button";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

/**
 * `ai`: resposta do Tutor (aba IA); a nota salva leva o selo "Gerado por IA". `generation`: rascunho de
 * "Criar materiais" (nota, mapa e exercícios viram material com o selo; cartões viram flashcards).
 */
type Source = { type: "post" | "message" | "ai" | "generation"; id: string };
/** `postId` é o atalho da Rede para `source: { type: "post" }`. */
type Props = { visible: boolean; onClose: () => void } & ({ postId: string } | { source: Source });

/** Folha para copiar um post, uma mensagem de canal ou uma resposta do Tutor para a biblioteca de uma matéria. */
export function SaveToSubjectSheet({ visible, onClose, ...from }: Props) {
  const source: Source = "source" in from ? from.source : { type: "post", id: from.postId };
  const noun = source.type === "post" ? "publicação" : source.type === "ai" ? "resposta" : "mensagem";
  const { colors } = useTheme();
  const cards = useSubjectCards();
  const copy = useSaveToSubject();
  const saveGeneration = useSaveGeneration();
  // Os dois têm a mesma forma para esta folha; só o corpo da chamada muda.
  const save = source.type === "generation" ? saveGeneration : copy;
  const { reset } = save;
  const saveIn = (subjectId: string) => {
    if (source.type === "generation") return saveGeneration.mutate({ generationId: source.id, subjectId });
    const target =
      source.type === "post"
        ? { postId: source.id }
        : source.type === "ai"
          ? { aiMessageId: source.id }
          : { messageId: source.id };
    copy.mutate({ ...target, subjectId });
  };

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
            {source.type === "ai"
              ? "Salva esta resposta como nota na biblioteca da matéria que você escolher, com o selo de IA."
              : source.type === "generation"
                ? "Salva este material na biblioteca da matéria que você escolher, com o selo de IA."
                : `Copia esta ${noun} para a biblioteca da matéria que você escolher.`}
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
                onPress={() => saveIn(c.subject_id)}
              />
            ))}
          </ScrollView>
          {savedIn ? (
            <Text variant="label" accessibilityLiveRegion="polite">
              {`Salvo em ${savedIn}`}
            </Text>
          ) : null}
          <ErrorText>{save.isError ? errorText(source.type, save.error) : null}</ErrorText>
          <Button label="Fechar" onPress={onClose} />
        </View>
      </View>
    </Modal>
  );
}

/** "Já salvo" (409) é igual nos dois; o resto da IA tem os textos próprios (termos, cota, IA fora do ar). */
function errorText(type: Source["type"], error: unknown): string {
  if (type === "generation" && error instanceof ApiError && error.status === 409) return "Este material já foi salvo.";
  if ((type === "ai" || type === "generation") && !(error instanceof ApiError && error.status === 409)) return aiErrorMessage(error).text;
  return socialErrorMessage(error, "save-to-subject");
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
