import { StyleSheet, View } from "react-native";

import { socialErrorMessage, useBlock } from "@/api/social";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

type Props = {
  userId: string;
  /** "@usuario" (ou o nome, quando a pessoa não tem @). */
  handle: string;
  onCancel: () => void;
  /** Chamado depois que o servidor confirmou o bloqueio. */
  onBlocked: () => void;
};

/**
 * Segunda etapa do bloqueio (menu da publicação, do perfil, do comentário e da mensagem): explica o efeito e só então
 * bloqueia. A `Sheet` em volta usa `locked={useIsBlocking()}` para não fechar com o pedido em andamento.
 */
export function BlockPanel({ userId, handle, onCancel, onBlocked }: Props) {
  const block = useBlock();
  return (
    <View style={styles.box}>
      <Text variant="heading" accessibilityRole="header">{`Bloquear ${handle}?`}</Text>
      <Text>Vocês deixam de ver as publicações, os comentários e as mensagens um do outro. Você pode desbloquear depois.</Text>
      <ErrorText>{block.isError ? socialErrorMessage(block.error) : null}</ErrorText>
      <Button
        label="Confirmar bloqueio"
        disabled={block.isPending}
        onPress={() => block.mutate(userId, { onSuccess: onBlocked })}
      />
      <Button label="Cancelar" variant="ghost" disabled={block.isPending} onPress={onCancel} />
    </View>
  );
}

const styles = StyleSheet.create({ box: { gap: tokens.space.md } });
