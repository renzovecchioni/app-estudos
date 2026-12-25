import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, View } from "react-native";

import { ApiError } from "@/api/client";
import { useEnrollments } from "@/api/hooks";
import { socialErrorMessage, useSearch } from "@/api/social";
import { useMe } from "@/api/productivity";
import type { CommunityHit, PostOut, QuestionHit, SearchOut, SearchType, SubjectHit, TopicHit, UserHit } from "@/api/types";
import { CommunityHitRow } from "@/features/comunidades/CommunityHitRow";
import { DiscoverRestricted } from "@/features/comunidades/DiscoverRestricted";
import { communityHref } from "@/features/comunidades/routes";
import { canDiscover } from "@/lib/participation";
import { PostCard } from "@/features/rede/PostCard";
import { postHref, profileHref } from "@/features/rede/routes";
import type { QueueItem } from "@/session/queue";
import { Avatar } from "@/ui/Avatar";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { ErrorState } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Screen } from "@/ui/Screen";
import { SegmentedControl } from "@/ui/SegmentedControl";
import { Text } from "@/ui/Text";
import { subjectColor } from "@/ui/subjectColor";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

type Filter = "all" | "users" | "posts" | "subjects" | "questions" | "communities";

const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "Tudo" },
  { value: "users", label: "Pessoas" },
  { value: "posts", label: "Publicações" },
  { value: "subjects", label: "Matérias" },
  { value: "questions", label: "Questões" },
  { value: "communities", label: "Comunidades" },
];

/** Seções que cada filtro mostra: um resultado antigo de outro filtro não vaza para a lista. */
const SECTIONS: Record<Filter, (keyof SearchOut)[]> = {
  all: ["users", "posts", "subjects", "topics", "questions"],
  users: ["users"],
  posts: ["posts"],
  subjects: ["subjects", "topics"],
  questions: ["questions"],
  communities: ["communities"],
};

const MIN_CHARS = 2;
const MAX_CHARS = 80;

type Row =
  | { key: string; kind: "title"; title: string }
  | { key: string; kind: "user"; user: UserHit }
  | { key: string; kind: "post"; post: PostOut }
  | { key: string; kind: "subject"; subject: SubjectHit }
  | { key: string; kind: "topic"; topic: TopicHit }
  | { key: string; kind: "question"; question: QuestionHit }
  | { key: string; kind: "community"; community: CommunityHit };

/** A API pode repetir um item entre consultas (Matérias junta duas): fica o primeiro de cada `id`. */
function uniqueBy<T>(items: T[], id: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = id(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function buildRows(data: SearchOut, filter: Filter): Row[] {
  const allowed = new Set(SECTIONS[filter]);
  const rows: Row[] = [];
  const section = (title: string, ...parts: Row[][]) => {
    const items = parts.flat();
    if (items.length === 0) return;
    rows.push({ key: `title:${title}`, kind: "title", title }, ...items);
  };
  if (allowed.has("users")) {
    section(
      "Pessoas",
      uniqueBy(data.users, (u) => u.username).map((user) => ({ key: `user:${user.username}`, kind: "user" as const, user })),
    );
  }
  if (allowed.has("posts")) {
    section(
      "Publicações",
      uniqueBy(data.posts, (p) => p.id).map((post) => ({ key: `post:${post.id}`, kind: "post" as const, post })),
    );
  }
  if (allowed.has("subjects")) {
    section(
      "Matérias",
      uniqueBy(data.subjects, (s) => s.id).map((subject) => ({
        key: `subject:${subject.id}`,
        kind: "subject" as const,
        subject,
      })),
      uniqueBy(data.topics, (t) => t.id).map((topic) => ({ key: `topic:${topic.id}`, kind: "topic" as const, topic })),
    );
  }
  if (allowed.has("questions")) {
    section(
      "Questões",
      uniqueBy(data.questions, (q) => q.id).map((question) => ({
        key: `question:${question.id}`,
        kind: "question" as const,
        question,
      })),
    );
  }
  if (allowed.has("communities")) {
    section(
      "Comunidades",
      uniqueBy(data.communities ?? [], (c) => c.id).map((community) => ({
        key: `community:${community.id}`,
        kind: "community" as const,
        community,
      })),
    );
  }
  return rows;
}

/** 403, 429 e falta de rede têm texto próprio; o resto é genérico (o servidor responde sem acento). */
function searchErrorMessage(error: unknown): string {
  if (error instanceof ApiError && (error.network || error.status === 403 || error.status === 429)) {
    return socialErrorMessage(error);
  }
  return "Não foi possível buscar. Tente de novo.";
}

const personName = (u: UserHit) => u.display_name ?? `@${u.username}`;

export default function BuscaScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const [text, setText] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const enrollments = useEnrollments();

  const typed = text.trim();
  // O servidor só aceita um `type` por consulta: Matérias pede `subjects` e `topics` juntos.
  const primaryType: SearchType = filter;
  const main = useSearch(text, primaryType);
  const topics = useSearch(filter === "subjects" ? text : "", "topics");
  const active = filter === "subjects" ? [main, topics] : [main];

  const enrolled = useMemo(() => new Set((enrollments.data ?? []).map((e) => e.subject_id)), [enrollments.data]);
  const merged = useMemo<SearchOut | null>(() => {
    if (!main.data || (filter === "subjects" && !topics.data)) return null;
    return { ...main.data, topics: [...main.data.topics, ...(filter === "subjects" ? (topics.data?.topics ?? []) : [])] };
  }, [main.data, topics.data, filter]);
  const rows = useMemo(() => (merged ? buildRows(merged, filter) : []), [merged, filter]);

  // Durante o debounce a consulta ativa ainda é a do termo anterior: o vazio e o erro dela não
  // valem para o que está digitado agora.
  const waiting = active.some((q) => q.term !== typed);
  const failed = waiting ? undefined : active.find((q) => q.isError && !q.isFetching);
  // Resultado do termo anterior mantido enquanto o novo chega: não vale como "nada encontrado".
  const stale = active.some((q) => q.isPlaceholderData);

  function openSubject(subjectId: string, name: string) {
    if (enrolled.has(subjectId)) {
      router.push({ pathname: "/aprender/[subjectId]", params: { subjectId } });
    } else {
      router.push({ pathname: "/aprender/adicionar", params: { q: name, subjectId } });
    }
  }

  function openQuestion(question: QuestionHit) {
    const queue: QueueItem[] = [{ questionId: question.id, topicName: question.subject_name, kind: "new" }];
    router.push({ pathname: "/sessao", params: { queue: JSON.stringify(queue) } });
  }

  function renderRow({ item }: { item: Row }) {
    switch (item.kind) {
      case "title":
        return (
          <Text variant="heading" accessibilityRole="header">
            {item.title}
          </Text>
        );
      case "user": {
        const name = personName(item.user);
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Ver perfil de ${name}`}
            onPress={() => router.push(profileHref(item.user.username))}
          >
            <Card style={styles.person}>
              <Avatar name={name} size={40} fileId={item.user.avatar_file_id} />
              <View style={styles.flex}>
                <Text variant="label" numberOfLines={1}>
                  {name}
                </Text>
                {item.user.display_name ? (
                  <Text variant="caption" numberOfLines={1}>
                    {`@${item.user.username}`}
                  </Text>
                ) : null}
              </View>
            </Card>
          </Pressable>
        );
      }
      case "post": {
        const { post } = item;
        return (
          <PostCard
            post={post}
            compact
            onOpen={() => router.push(postHref(post.id))}
            onOpenAuthor={post.author.username ? () => router.push(profileHref(post.author.username!)) : undefined}
          />
        );
      }
      case "subject":
        return (
          <PastelRow
            label={item.subject.name}
            title={item.subject.name}
            tone={item.subject.name}
            onPress={() => openSubject(item.subject.id, item.subject.name)}
          />
        );
      case "topic":
        return (
          <PastelRow
            label={`${item.topic.name}, ${item.topic.subject_name}`}
            title={item.topic.name}
            caption={item.topic.subject_name}
            tone={item.topic.subject_name}
            onPress={() => openSubject(item.topic.subject_id, item.topic.subject_name)}
          />
        );
      case "community":
        return (
          <CommunityHitRow
            community={item.community}
            // `withAnchor`: a lista da aba Comunidades fica embaixo, mesmo que a aba nunca tenha sido aberta.
            onOpen={() => router.push(communityHref(item.community.id), { withAnchor: true })}
          />
        );
      case "question":
        return (
          <PastelRow
            label={item.question.statement_excerpt}
            title={item.question.statement_excerpt}
            caption={item.question.subject_name}
            tone={item.question.subject_name}
            onPress={() => openQuestion(item.question)}
            plainTitle
          />
        );
    }
  }

  const loading = (
    <View style={styles.center}>
      <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel="Buscando" color={colors.ink} />
    </View>
  );

  let body;
  if (typed.length < MIN_CHARS) {
    body = <Text tone="muted">Digite ao menos 2 letras</Text>;
  } else if (failed) {
    body = (
      <ErrorState
        message={searchErrorMessage(failed.error)}
        onRetry={() => active.filter((q) => q.isError).forEach((q) => q.refetch())}
      />
    );
  } else if (!merged || (rows.length === 0 && (stale || waiting))) {
    body = loading;
  } else if (rows.length === 0) {
    body =
      filter === "communities" ? (
        <NoCommunities typed={typed} />
      ) : (
        <Text tone="muted">{`Nada encontrado para “${typed}”`}</Text>
      );
  } else {
    body = (
      <FlatList
        style={styles.list}
        contentContainerStyle={styles.listContent}
        data={rows}
        keyExtractor={(row) => row.key}
        renderItem={renderRow}
        keyboardShouldPersistTaps="handled"
        // Anexos pedem a URL assinada ao montar o cartão: só os próximos da tela são montados.
        windowSize={7}
        ItemSeparatorComponent={Gap}
      />
    );
  }

  return (
    <Screen>
      <Button label="Voltar" variant="ghost" onPress={() => router.back()} />
      <Text variant="title" accessibilityRole="header">
        Buscar
      </Text>
      <Field label="Buscar na Rede" value={text} onChangeText={setText} maxLength={MAX_CHARS} autoFocus />
      <SegmentedControl options={FILTERS} value={filter} onChange={setFilter} />
      {body}
    </Screen>
  );
}

/**
 * Lista vazia de comunidades. Para quem não pode descobrir, a API responde vazio sempre: o texto
 * explica o requisito em vez de dizer que nada existe. O perfil só é pedido neste caso.
 */
function NoCommunities({ typed }: { typed: string }) {
  const me = useMe();
  if (me.data && !canDiscover(me.data)) return <DiscoverRestricted />;
  return <Text tone="muted">{`Nada encontrado para “${typed}”`}</Text>;
}

type PastelRowProps = {
  label: string;
  title: string;
  caption?: string;
  /** Nome que decide a cor do cartão (a mesma matéria tem sempre a mesma cor). */
  tone: string;
  onPress: () => void;
  plainTitle?: boolean;
};

/** Cartão pastel tocável de matéria, assunto ou questão. Texto sobre pastel: `onPastel`. */
function PastelRow({ label, title, caption, tone, onPress, plainTitle }: PastelRowProps) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}>
      <Card color={subjectColor(tone).bg} style={styles.pastel}>
        <Text variant={plainTitle ? "body" : "heading"} tone="onPastel">
          {title}
        </Text>
        {caption ? (
          <Text variant="caption" tone="onPastelMuted">
            {caption}
          </Text>
        ) : null}
      </Card>
    </Pressable>
  );
}

const Gap = () => <View style={styles.gap} />;

const styles = StyleSheet.create({
  flex: { flex: 1 },
  list: { flex: 1 },
  listContent: { paddingBottom: tokens.space.lg },
  gap: { height: tokens.space.sm },
  center: { padding: tokens.space.xl, alignItems: "center" },
  person: { flexDirection: "row", alignItems: "center", gap: tokens.space.md, minHeight: tokens.touch.button },
  pastel: { gap: 2, minHeight: tokens.touch.button, justifyContent: "center" },
});
