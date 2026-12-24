import { MessageCircle } from "lucide-react-native";
import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { ActivityIndicator, FlatList, StyleSheet, View } from "react-native";

import type { AuthorOut, MessageOut, Role } from "@/api/types";
import { Button } from "@/ui/Button";
import { EmptyState } from "@/ui/EmptyState";
import { ErrorState } from "@/ui/ErrorState";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { MessageBubble, PendingBubble } from "./MessageBubble";
import type { OutboxEntry, ReplyTarget } from "./useOutbox";

type Row = { key: string; message: MessageOut } | { key: string; entry: OutboxEntry };

type Props = {
  /** Da mais nova à mais antiga, sem repetição. */
  messages: MessageOut[];
  /** As minhas a caminho, na ordem em que enviei: ficam depois de todas. */
  entries: OutboxEntry[];
  me: AuthorOut | undefined;
  /** Meu papel ativo na comunidade. */
  role: Role | null;
  blockedReason: string | null;
  /** Há um envio em andamento. */
  sending: boolean;
  older: "none" | "idle" | "loading" | "failed";
  onLoadOlder: () => void;
  onReply: (target: ReplyTarget) => void;
  onRetry: (entry: OutboxEntry) => void;
  onEdit: (entry: OutboxEntry) => void;
};

/**
 * Lista invertida: a mais nova embaixo; o "fim" dela é o topo da tela, onde entram as mais antigas.
 * O vazio fica FORA da FlatList: dentro, a inversão o viraria e a web lhe passaria `onLayout`.
 * `memo`: digitar no campo de envio não redesenha as mensagens.
 */
export const MessageList = memo(function MessageList(props: Props) {
  const { messages, entries, me, role, blockedReason, sending, older, onLoadOlder, onReply, onRetry, onEdit } = props;
  const { colors } = useTheme();
  const meId = me?.id;
  const list = useRef<FlatList<Row>>(null);

  const rows = useMemo<Row[]>(
    () => [
      ...entries.map((entry) => ({ key: entry.tempId, entry })).reverse(),
      ...messages.map((message) => ({ key: message.id, message })),
    ],
    [entries, messages],
  );

  // Ao enviar, vai para o fim da conversa mesmo que estivesse lendo as antigas.
  const last = entries[entries.length - 1]?.tempId;
  useEffect(() => {
    if (last) list.current?.scrollToOffset({ offset: 0, animated: true });
  }, [last]);

  const renderItem = useCallback(
    ({ item }: { item: Row }) => {
      if ("message" in item) {
        return (
          <MessageBubble
            message={item.message}
            meId={meId}
            role={role}
            blockedReason={blockedReason}
            onReply={onReply}
          />
        );
      }
      return me ? (
        <PendingBubble
          entry={item.entry}
          author={me}
          canRetry={!sending && blockedReason === null}
          onRetry={onRetry}
          onEdit={onEdit}
        />
      ) : null;
    },
    [me, meId, role, blockedReason, sending, onReply, onRetry, onEdit],
  );

  if (rows.length === 0) {
    return (
      <View style={styles.empty}>
        <EmptyState
          icon={MessageCircle}
          title="Nenhuma mensagem ainda"
          message="As mensagens deste canal aparecem aqui."
        />
      </View>
    );
  }
  return (
    <FlatList
      ref={list}
      accessibilityLabel="Mensagens do canal"
      accessibilityRole="list"
      inverted
      style={styles.list}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      data={rows}
      keyExtractor={(row) => row.key}
      renderItem={renderItem}
      // Quem lê as antigas não é empurrado quando chega uma nova; perto do fim, acompanha.
      maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 120 }}
      onEndReachedThreshold={0.5}
      // Depois de uma falha, só o botão tenta de novo.
      onEndReached={older === "idle" ? onLoadOlder : undefined}
      ListFooterComponent={
        <View style={styles.older}>
          {older === "loading" ? (
            <ActivityIndicator
              accessibilityRole="progressbar"
              accessibilityLabel="Carregando mensagens anteriores"
              color={colors.ink}
            />
          ) : older === "failed" ? (
            <ErrorState message="Não foi possível carregar. Tente de novo." onRetry={onLoadOlder} />
          ) : older === "idle" ? (
            <Button label="Carregar mensagens anteriores" variant="ghost" onPress={onLoadOlder} />
          ) : null}
        </View>
      }
    />
  );
});

const styles = StyleSheet.create({
  list: { flex: 1 },
  content: { paddingHorizontal: tokens.space.md },
  empty: { flex: 1, justifyContent: "center" },
  older: { paddingVertical: tokens.space.sm },
});
