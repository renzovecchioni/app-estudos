import { StyleSheet, View } from "react-native";

import type { AuthorOut, MessageOut } from "@/api/types";
import { authorName } from "@/features/rede/AuthorLine";
import { messageTime } from "@/lib/date";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { ReactionBar } from "./ReactionBar";
import type { OutboxEntry, ReplyTarget } from "./useOutbox";

const EXCERPT = 60;
/** Distingue os "Responder" iguais de uma lista para quem usa leitor de tela. */
function replyLabel(m: MessageOut): string {
  const text = m.body ?? "";
  const excerpt = text.length > EXCERPT ? `${text.slice(0, EXCERPT)}…` : text;
  return `Responder a ${authorName(m.author)}${excerpt ? `: ${excerpt}` : ""}`;
}

/** Nome e, quando o nome não é ele, o @usuário com a hora. */
function Head({ author, createdAt }: { author: AuthorOut; createdAt: string }) {
  const time = messageTime(createdAt);
  return (
    <View style={styles.head}>
      <Text variant="label" tone="onPastel" numberOfLines={1} style={styles.name}>
        {authorName(author)}
      </Text>
      <Text variant="caption" tone="onPastelMuted">
        {author.display_name && author.username ? `@${author.username} · ${time}` : time}
      </Text>
    </View>
  );
}

function Quote({ title, excerpt }: { title: string; excerpt?: string | null }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.quote, { borderLeftColor: colors.onPastelMuted }]}>
      <Text variant="caption" tone="onPastelMuted">
        {title}
      </Text>
      {excerpt ? (
        <Text variant="caption" tone="onPastel" numberOfLines={2}>
          {excerpt}
        </Text>
      ) : null}
    </View>
  );
}

type Props = {
  message: MessageOut;
  isOwn: boolean;
  blockedReason: string | null;
  onReply: (target: ReplyTarget) => void;
};

/** Uma mensagem do canal. Todo texto de usuário é texto puro: nada vira link nem HTML. */
export function MessageBubble({ message, isOwn, blockedReason, onReply }: Props) {
  const { colors } = useTheme();
  const { author, body, reply_to: reply } = message;
  const color = message.mentions_me ? colors.pastel.yellow : isOwn ? colors.pastel.blue : colors.pastel.lilac;
  return (
    <View style={styles.item}>
      <Card color={color} style={styles.bubble}>
        <Head author={author} createdAt={message.created_at} />
        {message.mentions_me ? (
          <Text variant="label" tone="onPastel">
            Mencionou você
          </Text>
        ) : null}
        {reply ? (
          "unavailable" in reply ? (
            <Quote title="mensagem original indisponível" />
          ) : (
            <Quote
              title={reply.author_username ? `Em resposta a @${reply.author_username}` : "Em resposta"}
              excerpt={reply.excerpt ?? "Mensagem sem texto"}
            />
          )
        ) : null}
        {body ? <Text tone="onPastel">{body}</Text> : null}
        {message.attachments.length ? <Text tone="onPastelMuted">Mensagem com anexo</Text> : null}
        {message.question ? <Text tone="onPastelMuted">Mensagem com questão</Text> : null}
        {message.status === "em_analise" ? <Badge label="Em análise" tone="warning" /> : null}
      </Card>
      <ReactionBar message={message} blockedReason={blockedReason} />
      {blockedReason === null ? (
        <Button
          label="Responder"
          variant="ghost"
          accessibilityLabel={replyLabel(message)}
          onPress={() => onReply({ id: message.id, name: authorName(author) })}
        />
      ) : null}
    </View>
  );
}

type PendingProps = {
  entry: OutboxEntry;
  author: AuthorOut;
  /** Outro envio em andamento, ou perdi a escrita. */
  canRetry: boolean;
  onRetry: (entry: OutboxEntry) => void;
  onEdit: (entry: OutboxEntry) => void;
};

/** Mensagem minha ainda sem confirmação: "Enviando…", ou o motivo da falha com o texto preservado. */
export function PendingBubble({ entry, author, canRetry, onRetry, onEdit }: PendingProps) {
  const { colors } = useTheme();
  const failed = entry.state === "failed";
  return (
    <View style={styles.item}>
      <Card color={colors.pastel.blue} style={styles.bubble}>
        <Head author={author} createdAt={entry.createdAt} />
        {entry.replyTo ? <Quote title={`Em resposta a ${entry.replyTo.name}`} /> : null}
        <Text tone="onPastel">{entry.body}</Text>
        {failed ? (
          <View accessibilityRole="alert">
            <Text variant="label" tone="onPastel">
              Não enviada
            </Text>
            <Text variant="caption" tone="onPastelMuted">
              {entry.error}
            </Text>
          </View>
        ) : (
          <Text variant="caption" tone="onPastelMuted">
            Enviando…
          </Text>
        )}
      </Card>
      {failed ? (
        <View style={styles.actions}>
          <Button label="Tentar de novo" variant="ghost" disabled={!canRetry} onPress={() => onRetry(entry)} />
          <Button label="Editar" variant="ghost" onPress={() => onEdit(entry)} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  item: { gap: tokens.space.xs, paddingVertical: tokens.space.sm },
  bubble: { gap: tokens.space.xs, padding: tokens.space.md },
  head: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: tokens.space.sm },
  name: { flexShrink: 1 },
  quote: { borderLeftWidth: 3, paddingLeft: tokens.space.sm },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
});
