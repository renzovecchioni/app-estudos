import { MessagesSquare } from "lucide-react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Platform, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { aiErrorMessage, useConversation, useDeleteConversation } from "@/api/ai";
import { ApiError } from "@/api/client";
import { useMe } from "@/api/productivity";
import type { TutorMessageOut } from "@/api/types";
import { ModeChips } from "@/features/ia/ModeChips";
import { SourcesUsed } from "@/features/ia/SourcesUsed";
import { PendingBubble, TutorBubble } from "@/features/ia/TutorBubble";
import { TutorComposer } from "@/features/ia/TutorComposer";
import { TwoTapButton } from "@/features/ia/TwoTapButton";
import { tutorHref } from "@/features/ia/routes";
import { MODE_CHIPS, TUTOR_DISCLAIMER, TUTOR_TEXT_MAX, nextHintLevel, textLength, type ChipMode } from "@/features/ia/tutor";
import { takeDraft } from "@/features/ia/tutorDrafts";
import { useConsentGate } from "@/features/ia/useConsentGate";
import { useTutorChat, type LastAnswer, type PendingMessage } from "@/features/ia/useTutorChat";
import { Button } from "@/ui/Button";
import { EmptyState } from "@/ui/EmptyState";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

type Row =
  | { key: string; kind: "thinking" }
  | { key: string; kind: "pending"; pending: PendingMessage }
  | { key: string; kind: "message"; message: TutorMessageOut };

const is404 = (error: unknown) => error instanceof ApiError && error.status === 404;

function Center({ children }: { children: React.ReactNode }) {
  return <View style={styles.center}>{children}</View>;
}

/** "Pensando…" anunciado como região viva: quem usa leitor de tela sabe que a resposta vem. */
function Thinking() {
  const { colors } = useTheme();
  return (
    <View
      accessible
      accessibilityLabel="Pensando…"
      accessibilityLiveRegion="polite"
      style={styles.thinking}
    >
      <ActivityIndicator color={colors.ink} />
      <Text tone="muted">Pensando…</Text>
    </View>
  );
}

export default function TutorChatScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const { id: rawId } = useLocalSearchParams<{ id: string }>();
  const id = rawId ?? "";
  const me = useMe();
  const timezone = me.data?.timezone;
  const conversation = useConversation(id);
  const remove = useDeleteConversation();
  const gate = useConsentGate();
  // Rascunho de uma saída forçada (aceite revogado) volta ao campo uma vez.
  const [text, setText] = useState(() => takeDraft(id) ?? "");

  const restoreText = useCallback(
    (back: string) => setText((current) => [back, current].filter((part) => part.trim()).join("\n")),
    [],
  );
  const chat = useTutorChat({ conversationId: id, conversation, timezone, restoreText, onConsentRequired: gate });

  const messages = useMemo(() => conversation.data?.messages ?? [], [conversation.data]);
  const detail = conversation.data;
  const hasContext = messages.length > 0 || !!detail?.question_id || !!detail?.subject_id;

  const goBack = () => (router.canGoBack() ? router.back() : router.replace(tutorHref()));

  function ask(mode: ChipMode) {
    const typed = text.trim();
    const chip = MODE_CHIPS.find((c) => c.mode === mode)!;
    const body = typed || chip.text;
    if (chat.busy || textLength(body) > TUTOR_TEXT_MAX) return;
    const ok = chat.submit(
      mode === "hint"
        ? { text: body, mode, hint_level: nextHintLevel(messages) }
        : { text: body, mode },
    );
    if (ok) setText("");
  }

  function sendText(body: string) {
    if (chat.submit({ text: body, mode: "free" })) setText("");
  }

  // O 404 vem antes do dado: conversa apagada (aqui ou em outro aparelho) não continua na tela.
  const notFound = is404(conversation.error);
  const rows = useMemo<Row[]>(() => {
    const list: Row[] = [];
    if (chat.thinking) list.push({ key: "thinking", kind: "thinking" });
    if (chat.pending) list.push({ key: "pending", kind: "pending", pending: chat.pending });
    for (const message of [...messages].reverse()) list.push({ key: message.id, kind: "message", message });
    return list;
  }, [chat.thinking, chat.pending, messages]);

  const lastNotice = (last: LastAnswer | null, message: TutorMessageOut) =>
    last && last.assistantId === message.id ? last : null;

  let content;
  if (notFound) {
    content = (
      <Center>
        <EmptyState
          icon={MessagesSquare}
          title="Conversa não encontrada"
          message="Ela pode ter sido apagada. Volte à lista para abrir outra."
        />
      </Center>
    );
  } else if (conversation.isError && !detail) {
    content = (
      <Center>
        <ErrorState message={aiErrorMessage(conversation.error, { timezone }).text} onRetry={() => conversation.refetch()} />
      </Center>
    );
  } else if (!detail) {
    content = (
      <Center>
        <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel="Carregando conversa" color={colors.ink} />
      </Center>
    );
  } else {
    content = (
      <>
        {rows.length === 0 ? (
          <Center>
            <EmptyState
              icon={MessagesSquare}
              title="Pergunte o que quiser"
              message="Escreva a dúvida abaixo ou use os atalhos para pedir explicação, passo a passo, dica ou uma questão parecida."
            />
          </Center>
        ) : (
          <FlatList
            accessibilityLabel="Mensagens da conversa"
            inverted
            style={styles.list}
            contentContainerStyle={styles.listContent}
            keyboardShouldPersistTaps="handled"
            data={rows}
            keyExtractor={(row) => row.key}
            renderItem={({ item }) => {
              if (item.kind === "thinking") return <Thinking />;
              if (item.kind === "pending") {
                return (
                  <PendingBubble
                    content={item.pending.body.text ?? ""}
                    state={item.pending.state === "sent" ? "sending" : item.pending.state}
                    error={item.pending.error}
                    onRetry={() => void chat.retry()}
                    onEdit={chat.edit}
                  />
                );
              }
              const { message } = item;
              const answer = message.role === "assistant" ? lastNotice(chat.last, message) : null;
              return (
                <TutorBubble role={message.role} content={message.content}>
                  {answer ? <SourcesUsed sources={answer.sources} /> : null}
                  {answer?.truncated ? (
                    <Text variant="caption">A resposta foi cortada no limite de tamanho. Peça para continuar.</Text>
                  ) : null}
                </TutorBubble>
              );
            }}
          />
        )}
        <ErrorText>{chat.notice}</ErrorText>
        <ModeChips disabled={chat.busy || (!text.trim() && !hasContext)} onPick={ask} />
        <TutorComposer text={text} onChangeText={setText} busy={chat.busy} onSend={sendText} />
      </>
    );
  }

  const removeError = remove.isError ? aiErrorMessage(remove.error, { timezone }) : null;

  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: colors.background }]}>
      <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View style={styles.header}>
          <Button label="Voltar" variant="ghost" onPress={goBack} />
          {detail && !notFound ? (
            <TwoTapButton
              label="Apagar conversa"
              confirmLabel="Confirmar exclusão"
              disabled={remove.isPending || chat.busy}
              onConfirm={() => {
                remove.reset();
                // `dismissTo` tira da pilha a conversa apagada: Voltar não cai nela.
                remove.mutate(id, { onSuccess: () => router.dismissTo(tutorHref()) });
              }}
            />
          ) : null}
        </View>
        {detail && !notFound ? (
          <View style={styles.title}>
            <Text variant="heading" accessibilityRole="header" numberOfLines={1}>
              {detail.title}
            </Text>
            <Text variant="caption">{TUTOR_DISCLAIMER}</Text>
            <ErrorText>{removeError?.text ?? null}</ErrorText>
          </View>
        ) : null}
        {content}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: tokens.space.sm,
    paddingHorizontal: tokens.space.md,
    paddingTop: tokens.space.md,
  },
  title: { paddingHorizontal: tokens.space.md, paddingVertical: tokens.space.sm, gap: tokens.space.xs },
  list: { flex: 1 },
  listContent: { paddingHorizontal: tokens.space.md },
  center: { flex: 1, justifyContent: "center", padding: tokens.space.md },
  thinking: { flexDirection: "row", alignItems: "center", gap: tokens.space.sm, paddingVertical: tokens.space.sm },
});
