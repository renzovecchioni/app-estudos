import { Ellipsis } from "lucide-react-native";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { socialErrorMessage, useBlock, useDeletePost } from "@/api/social";
import type { PostOut } from "@/api/types";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { authorName } from "./AuthorLine";
import { ReportForm } from "./ReportForm";
import { Sheet } from "./Sheet";

type Panel = "closed" | "menu" | "report" | "block" | "delete";

type Props = {
  post: PostOut;
  /** O usuário é o autor: só ele apaga; denunciar e bloquear a si mesmo não fazem sentido. */
  isOwn: boolean;
  /** Chamado depois de bloquear ou apagar: a tela sai da publicação (volta ao feed). */
  onLeave: () => void;
};

/** Menu da publicação: Denunciar, Bloquear @usuário (duas etapas) e, para o autor, Apagar (dois toques). */
export function PostMenu({ post, isOwn, onLeave }: Props) {
  const { colors } = useTheme();
  const [panel, setPanel] = useState<Panel>("closed");
  const block = useBlock();
  const remove = useDeletePost();
  const handle = post.author.username ? `@${post.author.username}` : authorName(post.author);

  const close = () => {
    setPanel("closed");
    block.reset();
    remove.reset();
  };
  const show = (next: Panel) => {
    block.reset();
    remove.reset();
    setPanel(next);
  };

  function confirmBlock() {
    block.mutate(post.author.id, {
      onSuccess: () => {
        close();
        onLeave();
      },
    });
  }
  function confirmDelete() {
    remove.mutate(post.id, {
      onSuccess: () => {
        close();
        onLeave();
      },
    });
  }

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Menu da publicação"
        onPress={() => show("menu")}
        style={[styles.trigger, { backgroundColor: colors.surface }]}
      >
        <Ellipsis size={22} color={colors.ink} />
      </Pressable>
      <Sheet visible={panel !== "closed"} onClose={close}>
        {panel === "menu" ? (
          <View style={styles.box}>
            <Text variant="heading" accessibilityRole="header">
              Opções da publicação
            </Text>
            {isOwn ? (
              <Button label="Apagar publicação" variant="ghost" onPress={() => show("delete")} />
            ) : (
              <>
                <Button label="Denunciar" variant="ghost" onPress={() => show("report")} />
                <Button label={`Bloquear ${handle}`} variant="ghost" onPress={() => show("block")} />
              </>
            )}
            <Button label="Fechar" onPress={close} />
          </View>
        ) : null}
        {panel === "report" ? <ReportForm targetType="post" targetId={post.id} onClose={close} /> : null}
        {panel === "block" ? (
          <View style={styles.box}>
            <Text variant="heading" accessibilityRole="header">{`Bloquear ${handle}?`}</Text>
            <Text>
              Vocês deixam de ver as publicações e os comentários um do outro. Você pode desbloquear depois.
            </Text>
            <ErrorText>{block.isError ? socialErrorMessage(block.error) : null}</ErrorText>
            <Button label="Confirmar bloqueio" disabled={block.isPending} onPress={confirmBlock} />
            <Button label="Cancelar" variant="ghost" onPress={close} />
          </View>
        ) : null}
        {panel === "delete" ? (
          <View style={styles.box}>
            <Text variant="heading" accessibilityRole="header">
              Apagar esta publicação?
            </Text>
            <Text>Ela some para todos, junto com os comentários. Não dá para desfazer.</Text>
            <ErrorText>{remove.isError ? socialErrorMessage(remove.error) : null}</ErrorText>
            <Button
              label="Confirmar exclusão da publicação"
              disabled={remove.isPending}
              onPress={confirmDelete}
            />
            <Button label="Cancelar" variant="ghost" onPress={close} />
          </View>
        ) : null}
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  trigger: {
    width: tokens.touch.min,
    height: tokens.touch.min,
    borderRadius: tokens.radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  box: { gap: tokens.space.md },
});
