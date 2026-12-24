import { CircleCheck, ThumbsUp, type LucideIcon } from "lucide-react-native";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import type { AuthorOut, CommentMark, CommentOut, CommentThread, PostKind } from "@/api/types";
import { Badge } from "@/ui/Badge";
import { Chip } from "@/ui/Chip";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { AuthorLine, authorHandle, authorName } from "./AuthorLine";

export type ReplyTarget = { parentId: string; name: string };

/** O que a lista de comentários sabe e que cada comentário precisa para decidir o que oferecer. */
export type CommentContext = {
  meId: string | null;
  postAuthorId: string;
  postKind: PostKind;
  /** Pode comentar e responder (maior de idade com `username`). */
  canReply: boolean;
  busy: boolean;
  onReply: (target: ReplyTarget) => void;
  onReport: (commentId: string) => void;
  onBlock: (author: AuthorOut) => void;
  onDelete: (commentId: string) => void;
  onMark: (commentId: string, mark: CommentMark | null) => void;
};

const MARK_STYLE: Record<CommentMark, { label: string; Icon: LucideIcon; pastel: "mint" | "blue" }> = {
  accepted: { label: "Solução aceita", Icon: CircleCheck, pastel: "mint" },
  helpful: { label: "Útil", Icon: ThumbsUp, pastel: "blue" },
};

/** Selo de marca: texto e ícone juntos (a cor sozinha não basta). */
function MarkBadge({ mark }: { mark: CommentMark }) {
  const { colors } = useTheme();
  const { label, Icon, pastel } = MARK_STYLE[mark];
  return (
    <View testID={`mark-${mark}`} style={[styles.mark, { backgroundColor: colors.pastel[pastel] }]}>
      <View testID={`mark-icon-${mark}`}>
        <Icon size={16} color={colors.onPastel} />
      </View>
      <Text variant="label" tone="onPastel">
        {label}
      </Text>
    </View>
  );
}

/**
 * `topRemoved`: o comentário de topo foi apagado. O servidor só aceita como pai um comentário legível;
 * responder à resposta (legível) segue sob o topo removido, então o alvo é a própria resposta.
 */
function CommentRow({ comment, ctx, topRemoved = false }: { comment: CommentOut; ctx: CommentContext; topRemoved?: boolean }) {
  const [armed, setArmed] = useState(false);
  const author = comment.author;
  const name = author ? authorName(author) : "Usuário";
  const label = (action: string) => `${action}: comentário de ${name}`;
  const own = !!author && author.id === ctx.meId;
  const isPostAuthor = ctx.meId !== null && ctx.meId === ctx.postAuthorId;
  const canMark = isPostAuthor && ctx.postKind === "doubt";
  const canDelete = own || isPostAuthor;

  return (
    <View testID={`comment-${comment.id}`} style={styles.comment}>
      {author ? <AuthorLine author={author} createdAt={comment.created_at} size={32} /> : null}
      <View style={styles.badges}>
        {comment.mark ? <MarkBadge mark={comment.mark} /> : null}
        {comment.status === "em_analise" ? <Badge label="Em análise" tone="warning" /> : null}
      </View>
      {/* Texto de usuário sempre como texto puro. */}
      <Text>{comment.body}</Text>
      <View style={styles.actions}>
        {ctx.canReply ? (
          <Chip
            label="Responder"
            accessibilityLabel={label("Responder")}
            onPress={() => ctx.onReply({ parentId: topRemoved ? comment.id : (comment.parent_id ?? comment.id), name })}
          />
        ) : null}
        {canMark ? (
          <>
            <Chip
              label={comment.mark === "helpful" ? "Remover marca de útil" : "Marcar como útil"}
              accessibilityLabel={label(comment.mark === "helpful" ? "Remover marca de útil" : "Marcar como útil")}
              active={comment.mark === "helpful"}
              onPress={() => !ctx.busy && ctx.onMark(comment.id, comment.mark === "helpful" ? null : "helpful")}
            />
            <Chip
              label={comment.mark === "accepted" ? "Remover solução aceita" : "Aceitar solução"}
              accessibilityLabel={label(comment.mark === "accepted" ? "Remover solução aceita" : "Aceitar solução")}
              active={comment.mark === "accepted"}
              onPress={() => !ctx.busy && ctx.onMark(comment.id, comment.mark === "accepted" ? null : "accepted")}
            />
          </>
        ) : null}
        {!own ? (
          <Chip label="Denunciar" accessibilityLabel={label("Denunciar")} onPress={() => ctx.onReport(comment.id)} />
        ) : null}
        {author && ctx.meId !== null && !own ? (
          <Chip
            label={`Bloquear ${authorHandle(author)}`}
            accessibilityLabel={label(`Bloquear ${authorHandle(author)}`)}
            onPress={() => ctx.onBlock(author)}
          />
        ) : null}
        {canDelete ? (
          armed ? (
            <>
              <Chip
                label="Confirmar exclusão"
                accessibilityLabel={label("Confirmar exclusão")}
                active
                onPress={() => {
                  if (ctx.busy) return;
                  setArmed(false);
                  ctx.onDelete(comment.id);
                }}
              />
              <Chip label="Cancelar" accessibilityLabel={label("Cancelar exclusão")} onPress={() => setArmed(false)} />
            </>
          ) : (
            <Chip label="Apagar" accessibilityLabel={label("Apagar")} onPress={() => setArmed(true)} />
          )
        ) : null}
      </View>
    </View>
  );
}

/** Comentário de topo com as respostas recuadas (um nível só). */
export function CommentThreadItem({ thread, ctx }: { thread: CommentThread; ctx: CommentContext }) {
  const { colors } = useTheme();
  const removed = thread.status === "removido";
  const replies = thread.replies.filter((r) => r.status !== "removido");
  // Apagado sem respostas visíveis não deixa rastro (o servidor só o devolve com respostas).
  if (removed && replies.length === 0) return null;
  return (
    <View testID={`thread-${thread.id}`} style={styles.thread}>
      {removed ? (
        <View testID={`comment-${thread.id}`}>
          <Text tone="muted">Comentário removido</Text>
        </View>
      ) : (
        <CommentRow comment={thread} ctx={ctx} />
      )}
      {replies.length > 0 ? (
        <View style={[styles.replies, { borderLeftColor: colors.border }]}>
          {replies.map((reply) => (
            <CommentRow key={reply.id} comment={reply} ctx={ctx} topRemoved={removed} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  thread: { gap: tokens.space.sm },
  comment: { gap: tokens.space.sm },
  replies: { gap: tokens.space.md, marginLeft: tokens.space.lg, paddingLeft: tokens.space.md, borderLeftWidth: 2 },
  badges: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
  mark: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: tokens.space.xs,
    paddingHorizontal: tokens.space.sm,
    paddingVertical: tokens.space.xs,
    borderRadius: tokens.radius.pill,
  },
});
