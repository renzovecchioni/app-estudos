import { useRouter } from "expo-router";
import { Ellipsis } from "lucide-react-native";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import type { AuthorOut, MessageOut, Role } from "@/api/types";
import { AttachmentGallery } from "@/features/rede/AttachmentGallery";
import { authorName } from "@/features/rede/AuthorLine";
import { messageTime } from "@/lib/date";
import type { QueueItem } from "@/session/queue";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { MessageMenu } from "./MessageMenu";
import { ReactionBar } from "./ReactionBar";
import type { OutboxEntry, ReplyTarget } from "./useOutbox";

const EXCERPT = 60;
const shorten = (text: string) => (text.length > EXCERPT ? `${text.slice(0, EXCERPT)}…` : text);
/** "Bia: começo do texto": distingue os botões iguais de uma lista para quem usa leitor de tela. */
const describe = (m: MessageOut) => `${authorName(m.author)}${m.body ? `: ${shorten(m.body)}` : ""}`;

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

/** Questão do catálogo: só o enunciado (a API não manda o gabarito) e o caminho para resolvê-la. */
function QuestionCard({ question }: { question: NonNullable<MessageOut["question"]> }) {
  const router = useRouter();
  function solve() {
    const queue: QueueItem[] = [{ questionId: question.id, topicName: question.subject_name, kind: "new" }];
    router.push({ pathname: "/sessao", params: { queue: JSON.stringify(queue) } });
  }
  return (
    <View style={styles.question}>
      <Text variant="caption" tone="onPastelMuted">{`Questão de ${question.subject_name}`}</Text>
      <Text tone="onPastel">{question.statement}</Text>
      <Button
        label="Resolver"
        variant="ghost"
        accessibilityLabel={`Resolver: ${shorten(question.statement)}`}
        onPress={solve}
      />
    </View>
  );
}

type Props = {
  message: MessageOut;
  /** Sem o perfil carregado não se sabe o que é meu: o menu espera. */
  meId: string | undefined;
  /** Meu papel ativo na comunidade. */
  role: Role | null;
  blockedReason: string | null;
  onReply: (target: ReplyTarget) => void;
};

/** Uma mensagem do canal. Todo texto de usuário é texto puro: nada vira link nem HTML. */
export function MessageBubble({ message, meId, role, blockedReason, onReply }: Props) {
  const { colors } = useTheme();
  const [menu, setMenu] = useState(false);
  const isOwn = message.author.id === meId;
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
        {message.question ? <QuestionCard question={message.question} /> : null}
        {message.status === "em_analise" ? <Badge label="Em análise" tone="warning" /> : null}
      </Card>
      <AttachmentGallery
        attachments={message.attachments}
        authorName={authorName(author)}
        origin="mensagem"
        cropped
      />
      <ReactionBar message={message} blockedReason={blockedReason} />
      <View style={styles.actions}>
        {blockedReason === null ? (
          <Button
            label="Responder"
            variant="ghost"
            accessibilityLabel={`Responder a ${describe(message)}`}
            onPress={() => onReply({ id: message.id, name: authorName(author) })}
          />
        ) : null}
        {meId ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Opções da mensagem de ${describe(message)}`}
            onPress={() => setMenu(true)}
            style={[styles.menu, { backgroundColor: colors.surface }]}
          >
            <Ellipsis size={22} color={colors.ink} />
          </Pressable>
        ) : null}
      </View>
      {menu ? (
        <MessageMenu
          message={message}
          isOwn={isOwn}
          role={role}
          blockedReason={blockedReason}
          onReply={onReply}
          onClose={() => setMenu(false)}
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

/** Mensagem minha ainda sem confirmação: "Enviando…", ou o motivo da falha com o conteúdo preservado. */
export function PendingBubble({ entry, author, canRetry, onRetry, onEdit }: PendingProps) {
  const { colors } = useTheme();
  const failed = entry.state === "failed";
  return (
    <View style={styles.item}>
      <Card color={colors.pastel.blue} style={styles.bubble}>
        <Head author={author} createdAt={entry.createdAt} />
        {entry.replyTo ? <Quote title={`Em resposta a ${entry.replyTo.name}`} /> : null}
        {entry.body ? <Text tone="onPastel">{entry.body}</Text> : null}
        {entry.question ? <Text tone="onPastel">{`Questão: ${entry.question.excerpt}`}</Text> : null}
        {entry.attachments.map((a) => (
          <Text key={a.key} variant="caption" tone="onPastelMuted">
            {`Anexo: ${a.name}`}
          </Text>
        ))}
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
  question: { gap: tokens.space.xs },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
  menu: {
    width: tokens.touch.button,
    height: tokens.touch.button,
    borderRadius: tokens.radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
});
