import { Clock, Flame } from "lucide-react-native";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import type { Achievement, PostKind, PostOut } from "@/api/types";
import { AiBadge } from "@/features/ia/AiBadge";
import { AskTutorButton } from "@/features/ia/AskTutorButton";
import { questionDraft } from "@/features/ia/tutorAsk";
import { plural } from "@/lib/format";
import { Badge } from "@/ui/Badge";
import { Card } from "@/ui/Card";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { AttachmentGallery } from "./AttachmentGallery";
import { AuthorLine, authorName } from "./AuthorLine";
import { CommunityBadge } from "./CommunityBadge";
import { QuestionBlock } from "./QuestionBlock";

const KIND_LABEL: Record<PostKind, string> = {
  text: "Texto",
  doubt: "Dúvida",
  question: "Questão",
  summary: "Resumo",
  material: "Material",
  achievement: "Conquista",
  routine: "Rotina",
};

/** O servidor já monta o texto no corpo; isto cobre só um corpo ausente. Mesmo texto da API. */
function achievementText(a: Achievement): string {
  if (a.type === "streak") return `Sequência de ${a.value} dias de estudo`;
  const hours = Math.floor(a.value / 60);
  const minutes = a.value % 60;
  const parts = [...(hours ? [`${hours} h`] : []), ...(minutes ? [`${minutes} min`] : [])];
  return `Estudei ${parts.join(" ")} nos últimos 7 dias`;
}

const snippet = (text: string | null) => (text && text.length > 80 ? `${text.slice(0, 80)}…` : text);

type Props = {
  post: PostOut;
  /** Abre a publicação; sem isto o cabeçalho do cartão não é um botão. */
  onOpen?: () => void;
  /** Abre o perfil do autor; só vale com `username` (sem ele o autor não tem perfil). */
  onOpenAuthor?: () => void;
  /** Versão de lista: corpo cortado em 6 linhas. */
  compact?: boolean;
};

/** Publicação da Rede. Todo texto é texto puro (nada de HTML nem Markdown). */
export function PostCard({ post, onOpen, onOpenAuthor, compact }: Props) {
  const { colors } = useTheme();
  const name = authorName(post.author);
  const subjectLine = post.subject
    ? post.topic
      ? `${post.subject.name} · ${post.topic.name}`
      : post.subject.name
    : null;
  const achievement = post.kind === "achievement" ? post.achievement : null;
  const AchievementIcon = achievement?.type === "week_study" ? Clock : Flame;

  const authorLine = <AuthorLine author={post.author} createdAt={post.created_at} />;
  const openAuthor = post.author.username ? onOpenAuthor : undefined;
  const openable = (children: ReactNode) =>
    onOpen ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Abrir publicação de ${name}${
          snippet(post.title ?? post.body) ? `: ${snippet(post.title ?? post.body)}` : ""
        }`}
        onPress={onOpen}
      >
        {children}
      </Pressable>
    ) : (
      children
    );
  const headBody = (
    <View style={styles.head}>
      <View style={styles.badges}>
        <Badge label={KIND_LABEL[post.kind]} />
        {post.status === "em_analise" ? <Badge label="Em análise" tone="warning" /> : null}
        {post.ai_generated ? <AiBadge label="Contém conteúdo gerado por IA" /> : null}
      </View>
      {post.title ? <Text variant="heading">{post.title}</Text> : null}
      {post.body && !achievement ? <Text numberOfLines={compact ? 6 : undefined}>{post.body}</Text> : null}
      {subjectLine ? <Text variant="caption">{subjectLine}</Text> : null}
    </View>
  );

  return (
    <Card style={styles.card}>
      {post.community ? <CommunityBadge community={post.community} /> : null}
      {openAuthor ? (
        <View style={styles.head}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Ver perfil de ${name}`}
            onPress={openAuthor}
            style={styles.authorTouch}
          >
            {authorLine}
          </Pressable>
          {openable(headBody)}
        </View>
      ) : (
        openable(
          <View style={styles.head}>
            {authorLine}
            {headBody}
          </View>,
        )
      )}
      {achievement ? (
        <Card color={colors.pastel.mint} style={styles.achievement}>
          <AchievementIcon size={24} color={colors.onPastel} />
          <Text variant="heading" tone="onPastel" style={styles.achievementText}>
            {post.body ?? achievementText(achievement)}
          </Text>
        </Card>
      ) : null}
      <AttachmentGallery attachments={post.attachments} authorName={name} cropped={compact} />
      {post.question ? (
        <QuestionBlock postId={post.id} question={post.question} answerCount={post.answer_count} />
      ) : null}
      {/* A questão da publicação não é do catálogo (sem id): o enunciado vai ao campo do Tutor, sem gabarito. */}
      {post.kind === "question" && post.question ? (
        <AskTutorButton ask={{ text: questionDraft(post.question) }} />
      ) : null}
      <View style={styles.counters}>
        <Text variant="caption">{plural(post.support_count, "apoio", "apoios")}</Text>
        <Text variant="caption">{plural(post.comment_count, "comentário", "comentários")}</Text>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: tokens.space.md },
  head: { gap: tokens.space.sm },
  authorTouch: { minHeight: tokens.touch.min, justifyContent: "center" },
  badges: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
  achievement: { flexDirection: "row", alignItems: "center", gap: tokens.space.md },
  achievementText: { flex: 1 },
  counters: { flexDirection: "row", gap: tokens.space.md },
});
