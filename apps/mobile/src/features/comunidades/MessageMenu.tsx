import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { dropMessages, useDeleteMessage } from "@/api/communities";
import { socialErrorMessage, useIsBlocking } from "@/api/social";
import type { MessageOut, Role } from "@/api/types";
import { authorHandle, authorName } from "@/features/rede/AuthorLine";
import { BlockPanel } from "@/features/rede/BlockPanel";
import { ReportForm } from "@/features/rede/ReportForm";
import { AskTutorButton } from "@/features/ia/AskTutorButton";
import { SaveToSubjectSheet } from "@/features/rede/SaveToSubjectSheet";
import { Sheet } from "@/features/rede/Sheet";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { ReactionBar } from "./ReactionBar";
import { canDeleteMessage } from "./permissions";
import type { ReplyTarget } from "./useOutbox";

type Panel = "menu" | "react" | "save" | "report" | "block" | "delete";

type Props = {
  message: MessageOut;
  isOwn: boolean;
  /** Meu papel ativo na comunidade. */
  role: Role | null;
  blockedReason: string | null;
  onReply: (target: ReplyTarget) => void;
  onClose: () => void;
};

/** Opções de uma mensagem, só as que a API aceitaria. Monte só enquanto estiver aberto. */
export function MessageMenu({ message, isOwn, role, blockedReason, onReply, onClose }: Props) {
  const client = useQueryClient();
  const [panel, setPanel] = useState<Panel>("menu");
  const remove = useDeleteMessage(message.channel_id);
  const blocking = useIsBlocking();
  const { author } = message;
  const handle = authorHandle(author);
  const canWrite = blockedReason === null;

  return (
    <Sheet visible onClose={onClose} locked={blocking || remove.isPending}>
      {/* "Salvar" abre por cima do menu: no iOS, trocar uma folha por outra no mesmo instante falha. */}
      {panel === "menu" || panel === "save" ? (
        <View style={styles.box}>
          <Text variant="heading" accessibilityRole="header">
            Opções da mensagem
          </Text>
          {canWrite ? (
            <>
              <Button
                label="Responder"
                variant="ghost"
                onPress={() => {
                  onReply({ id: message.id, name: authorName(author) });
                  onClose();
                }}
              />
              <Button label="Reagir" variant="ghost" onPress={() => setPanel("react")} />
            </>
          ) : null}
          <Button label="Salvar na matéria" variant="ghost" onPress={() => setPanel("save")} />
          {/* Só a questão do catálogo tem id para o Tutor; mensagem sem questão não oferece. */}
          {message.question ? <AskTutorButton ask={{ questionId: message.question.id }} onOpen={onClose} /> : null}
          {!isOwn ? (
            <>
              <Button label="Denunciar" variant="ghost" onPress={() => setPanel("report")} />
              <Button label={`Bloquear ${handle}`} variant="ghost" onPress={() => setPanel("block")} />
            </>
          ) : null}
          {canDeleteMessage(role, isOwn) ? (
            <Button label="Apagar" variant="ghost" onPress={() => setPanel("delete")} />
          ) : null}
          <Button label="Fechar" onPress={onClose} />
          <SaveToSubjectSheet
            source={{ type: "message", id: message.id }}
            visible={panel === "save"}
            onClose={() => setPanel("menu")}
          />
        </View>
      ) : null}
      {panel === "react" ? (
        <View style={styles.box}>
          <Text variant="heading" accessibilityRole="header">
            Reagir à mensagem
          </Text>
          <ReactionBar message={message} blockedReason={blockedReason} />
          <Button label="Fechar" onPress={onClose} />
        </View>
      ) : null}
      {panel === "report" ? <ReportForm targetType="message" targetId={message.id} onClose={onClose} /> : null}
      {panel === "block" ? (
        <BlockPanel
          userId={author.id}
          handle={handle}
          onCancel={onClose}
          onBlocked={() => {
            onClose();
            void dropMessages(client, message.channel_id, (m) => m.author.id === author.id);
          }}
        />
      ) : null}
      {panel === "delete" ? (
        <View style={styles.box}>
          <Text variant="heading" accessibilityRole="header">
            Apagar esta mensagem?
          </Text>
          <Text>Ela some para todos. Não dá para desfazer.</Text>
          <ErrorText>{remove.isError ? socialErrorMessage(remove.error) : null}</ErrorText>
          <Button
            label="Confirmar exclusão da mensagem"
            disabled={remove.isPending}
            // Ao dar certo a mensagem sai da lista, e este menu com ela.
            onPress={() => remove.mutate(message.id)}
          />
          <Button label="Cancelar" variant="ghost" disabled={remove.isPending} onPress={onClose} />
        </View>
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({ box: { gap: tokens.space.md } });
