import { useMemo, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { useMe } from "@/api/productivity";
import {
  socialErrorMessage,
  useComments,
  useCreateComment,
  useDeleteComment,
  useIsBlocking,
  useMarkComment,
} from "@/api/social";
import type { AuthorOut, CommentMark, CommentThread, PostOut } from "@/api/types";
import { canParticipate } from "@/lib/participation";
import { Button } from "@/ui/Button";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { authorHandle } from "./AuthorLine";
import { BlockPanel } from "./BlockPanel";
import { CommentThreadItem, type CommentContext, type ReplyTarget } from "./CommentThread";
import { ReportForm } from "./ReportForm";
import { RestrictedBanner } from "./RestrictedBanner";
import { Sheet } from "./Sheet";

export const COMMENT_MAX = 2000;

/** Junta as páginas sem repetir comentário de topo (uma página nova pode reler o que já veio). */
function flattenThreads(pages: { items: CommentThread[] }[] | undefined): CommentThread[] {
  const seen = new Set<string>();
  const out: CommentThread[] = [];
  for (const page of pages ?? []) {
    for (const thread of page.items) {
      if (seen.has(thread.id)) continue;
      seen.add(thread.id);
      out.push(thread);
    }
  }
  return out;
}

/** Comentários do post, campo para comentar (ou o aviso de quem não pode) e as ações de cada um. */
export function CommentsSection({ post }: { post: PostOut }) {
  const { colors } = useTheme();
  const me = useMe();
  const comments = useComments(post.id);
  const create = useCreateComment();
  const remove = useDeleteComment();
  const mark = useMarkComment();
  const [text, setText] = useState("");
  const [replyTo, setReplyTo] = useState<ReplyTarget | null>(null);
  const [reporting, setReporting] = useState<string | null>(null);
  const [blocking, setBlocking] = useState<AuthorOut | null>(null);
  const blockPending = useIsBlocking();
  const [actionError, setActionError] = useState<string | null>(null);

  const threads = useMemo(() => flattenThreads(comments.data?.pages), [comments.data]);
  const canComment = !!me.data && canParticipate(me.data);

  function send() {
    const body = text.trim();
    if (!body || create.isPending) return;
    create.mutate(
      { postId: post.id, body, ...(replyTo ? { parentId: replyTo.parentId } : {}) },
      {
        onSuccess: () => {
          setText("");
          setReplyTo(null);
        },
      },
    );
  }

  const fail = (error: unknown) => setActionError(socialErrorMessage(error));
  const ctx: CommentContext = {
    meId: me.data?.id ?? null,
    postAuthorId: post.author.id,
    postKind: post.kind,
    canReply: canComment,
    busy: remove.isPending || mark.isPending,
    onReply: (target) => setReplyTo(target),
    onReport: (commentId) => setReporting(commentId),
    onBlock: (author) => setBlocking(author),
    onDelete: (commentId) => {
      setActionError(null);
      remove.mutate({ postId: post.id, commentId }, { onError: fail });
    },
    onMark: (commentId, value: CommentMark | null) => {
      setActionError(null);
      mark.mutate({ postId: post.id, commentId, mark: value }, { onError: fail });
    },
  };

  const loadingFirst = comments.isPending;
  // Falha de "Carregar mais" com comentários na tela: mantém a lista e põe a mensagem no rodapé.
  const failedWithThreads = comments.isError && !comments.isFetching && threads.length > 0;

  return (
    <View style={styles.section}>
      <Text variant="heading" accessibilityRole="header">
        Comentários
      </Text>
      {loadingFirst ? (
        <ActivityIndicator
          accessibilityRole="progressbar"
          accessibilityLabel="Carregando comentários"
          color={colors.ink}
        />
      ) : comments.isError && threads.length === 0 ? (
        <ErrorState message="Não foi possível carregar os comentários." onRetry={() => comments.refetch()} />
      ) : threads.length === 0 ? (
        <Text tone="muted">Nenhum comentário ainda.</Text>
      ) : (
        threads.map((thread) => <CommentThreadItem key={thread.id} thread={thread} ctx={ctx} />)
      )}
      <ErrorText>{actionError}</ErrorText>
      {failedWithThreads ? (
        <ErrorState
          message="Não foi possível carregar mais comentários."
          onRetry={() => (comments.isFetchNextPageError ? comments.fetchNextPage() : comments.refetch())}
        />
      ) : comments.hasNextPage ? (
        <Button
          label={comments.isFetchingNextPage ? "Carregando…" : "Carregar mais comentários"}
          variant="ghost"
          disabled={comments.isFetchingNextPage}
          onPress={() => comments.fetchNextPage()}
        />
      ) : null}

      {canComment ? (
        <View style={styles.composer}>
          {replyTo ? (
            <View style={styles.replying}>
              <Text variant="label" style={styles.replyingText}>{`Respondendo a ${replyTo.name}`}</Text>
              <Button label="Cancelar resposta" variant="ghost" onPress={() => setReplyTo(null)} />
            </View>
          ) : null}
          <Field
            label="Escreva um comentário"
            value={text}
            onChangeText={setText}
            maxLength={COMMENT_MAX}
            multiline
          />
          <ErrorText>{create.isError ? socialErrorMessage(create.error) : null}</ErrorText>
          <Button
            label={replyTo ? "Enviar resposta" : "Comentar"}
            disabled={!text.trim() || create.isPending}
            onPress={send}
          />
        </View>
      ) : (
        <RestrictedBanner />
      )}

      <Sheet visible={reporting !== null} onClose={() => setReporting(null)}>
        {reporting ? <ReportForm targetType="comment" targetId={reporting} onClose={() => setReporting(null)} /> : null}
      </Sheet>
      <Sheet visible={blocking !== null} onClose={() => setBlocking(null)} locked={blockPending}>
        {/* Bloqueado, os comentários são relidos e os da pessoa somem; a publicação continua aberta. */}
        {blocking ? (
          <BlockPanel
            userId={blocking.id}
            handle={authorHandle(blocking)}
            onCancel={() => setBlocking(null)}
            onBlocked={() => setBlocking(null)}
          />
        ) : null}
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: tokens.space.md },
  composer: { gap: tokens.space.md },
  replying: { flexDirection: "row", alignItems: "center", gap: tokens.space.sm },
  replyingText: { flex: 1 },
});
