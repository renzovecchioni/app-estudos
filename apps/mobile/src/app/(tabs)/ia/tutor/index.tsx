import { MessagesSquare } from "lucide-react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, View } from "react-native";

import { aiErrorMessage, flattenConversations, useConversations, useCreateConversation } from "@/api/ai";
import { ApiError } from "@/api/client";
import { useQuestion } from "@/api/hooks";
import { useSubjectCards } from "@/api/learn";
import { useMe } from "@/api/productivity";
import { hubHref, tutorChatHref } from "@/features/ia/routes";
import { readAsk } from "@/features/ia/tutorAsk";
import { saveDraft } from "@/features/ia/tutorDrafts";
import { TutorAskCard } from "@/features/ia/TutorAskCard";
import { useConsentGate } from "@/features/ia/useConsentGate";
import { plural } from "@/lib/format";
import { relativeTime } from "@/lib/date";
import { useRefetchOnFocus } from "@/lib/useRefetchOnFocus";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { Chip } from "@/ui/Chip";
import { EmptyState } from "@/ui/EmptyState";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

/** 409 ao criar é o teto de conversas por usuário (o servidor manda o texto; aqui vai o nosso). */
const TOO_MANY = "Você chegou ao limite de conversas. Apague uma para abrir outra.";

export default function TutorListScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const me = useMe();
  const timezone = me.data?.timezone;
  const query = useConversations();
  const create = useCreateConversation();
  const gate = useConsentGate();
  const cards = useSubjectCards();
  // Vindo de outra aba ("Perguntar ao Tutor"): a questão e a matéria já escolhidas.
  const params = useLocalSearchParams<{ question_id?: string; subject_id?: string; text?: string }>();
  const { question_id: askQuestion, subject_id: askSubject, text: askText } = params;
  const ask = useMemo(
    () => readAsk({ question_id: askQuestion, subject_id: askSubject, text: askText }),
    [askQuestion, askSubject, askText],
  );
  // Só a questão do catálogo é lida; sem ela carregada não se abre conversa sobre o que não se vê.
  const question = useQuestion(ask && !ask.text ? (ask.questionId ?? "") : "");
  const questionMissing = !!ask && !ask.text && !question.data;
  // A matéria vale para a conversa toda e é escolhida aqui: a API não a muda depois de criada.
  const [subjectId, setSubjectId] = useState<string | null>(ask?.subjectId ?? null);
  useRefetchOnFocus(query.refetch);

  const conversations = flattenConversations(query.data);
  const listError = query.isError ? aiErrorMessage(query.error, { timezone }) : null;
  useEffect(() => {
    if (listError?.code === "consent_required") gate(ask);
  }, [listError?.code, gate, ask]);

  const createError = create.isError
    ? create.error instanceof ApiError && create.error.status === 409
      ? { code: "full", text: TOO_MANY }
      : aiErrorMessage(create.error, { timezone })
    : null;
  useEffect(() => {
    if (createError?.code === "consent_required") gate(ask);
  }, [createError?.code, gate, ask]);

  // A matéria vinda do pedido só vale se for uma das minhas (os chips são o que o servidor aceita).
  const subjectOk = subjectId !== null && cards.data?.some((c) => c.subject_id === subjectId);
  const open = () =>
    create.mutate(
      { ...(subjectOk ? { subject_id: subjectId } : {}), ...(ask?.questionId ? { question_id: ask.questionId } : {}) },
      {
        onSuccess: (created) => {
          // O texto da publicação espera no campo da conversa nova (nada é enviado sozinho).
          if (ask?.text) saveDraft(created.id, ask.text);
          // O pedido foi usado: ao voltar, a lista não oferece a mesma conversa de novo.
          if (ask) router.setParams({ question_id: undefined, subject_id: undefined, text: undefined });
          router.push(tutorChatHref(created.id));
        },
      },
    );

  const goBack = () => (router.canGoBack() ? router.back() : router.replace(hubHref()));

  let body;
  if (query.isPending) {
    body = <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel="Carregando conversas" color={colors.ink} />;
  } else if (listError && conversations.length === 0) {
    body = <ErrorState message={listError.text} onRetry={() => query.refetch()} />;
  } else if (conversations.length === 0) {
    body = (
      <EmptyState
        icon={MessagesSquare}
        title="Nenhuma conversa ainda"
        message="Toque em Nova conversa para tirar uma dúvida com o Tutor IA."
      />
    );
  } else {
    body = (
      <FlatList
        accessibilityLabel="Conversas com o Tutor IA"
        data={conversations}
        keyExtractor={(c) => c.id}
        contentContainerStyle={styles.list}
        ListFooterComponent={
          query.hasNextPage ? (
            <Button
              label="Carregar mais conversas"
              variant="ghost"
              disabled={query.isFetchingNextPage}
              onPress={() => void query.fetchNextPage({ cancelRefetch: false })}
            />
          ) : undefined
        }
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${item.title}. ${plural(item.message_count, "mensagem", "mensagens")}`}
            onPress={() => router.push(tutorChatHref(item.id))}
          >
            <Card style={styles.row}>
              <Text variant="heading" numberOfLines={2}>
                {item.title}
              </Text>
              <Text variant="caption">
                {`${plural(item.message_count, "mensagem", "mensagens")} · ${relativeTime(item.updated_at)}`}
              </Text>
            </Card>
          </Pressable>
        )}
      />
    );
  }

  return (
    <Screen>
      <View style={styles.top}>
        <Button label="Voltar" variant="ghost" onPress={goBack} />
      </View>
      <Text variant="title" accessibilityRole="header">
        Tutor IA
      </Text>
      {cards.data && cards.data.length > 0 ? (
        <View style={styles.subjects}>
          <Text variant="label">Matéria da conversa (opcional)</Text>
          <Text variant="caption">Com uma matéria o Tutor pode usar seus materiais de apoio.</Text>
          <View style={styles.chips}>
            <Chip label="Sem matéria" accessibilityLabel="Sem matéria" active={subjectId === null} onPress={() => setSubjectId(null)} />
            {cards.data.map((c) => (
              <Chip
                key={c.subject_id}
                label={c.name}
                accessibilityLabel={`Matéria ${c.name}`}
                active={c.subject_id === subjectId}
                onPress={() => setSubjectId(c.subject_id)}
              />
            ))}
          </View>
        </View>
      ) : null}
      {ask ? <TutorAskCard ask={ask} question={question} /> : null}
      <Button label={ask ? "Conversar sobre esta questão" : "Nova conversa"} disabled={create.isPending || questionMissing} onPress={open} />
      <ErrorText>{createError && createError.code !== "consent_required" ? createError.text : null}</ErrorText>
      <View style={styles.body}>{body}</View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  top: { alignItems: "flex-start" },
  subjects: { gap: tokens.space.sm },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
  body: { flex: 1 },
  list: { gap: tokens.space.sm, paddingBottom: tokens.space.lg },
  row: { gap: tokens.space.xs },
});
