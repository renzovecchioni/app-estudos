import { MessagesSquare } from "lucide-react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Platform, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { aiErrorMessage, useConsent, useConversation, useDeleteConversation } from "@/api/ai";
import { ApiError } from "@/api/client";
import { useSubjectCards } from "@/api/learn";
import { useDeleteFile } from "@/api/materials";
import { useMe } from "@/api/productivity";
import type { TutorMessageIn, TutorMessageOut } from "@/api/types";
import { AttachmentTray } from "@/features/ia/AttachmentTray";
import { MaterialPicker } from "@/features/ia/MaterialPicker";
import { ModeChips } from "@/features/ia/ModeChips";
import { SourcesUsed } from "@/features/ia/SourcesUsed";
import { PendingBubble, TutorBubble } from "@/features/ia/TutorBubble";
import { TutorComposer } from "@/features/ia/TutorComposer";
import { TwoTapButton } from "@/features/ia/TwoTapButton";
import { attachmentsBlock, tutorAttachmentIssue } from "@/features/ia/attachments";
import { stashShare } from "@/features/ia/aiShare";
import { privacyHref, tutorHref } from "@/features/ia/routes";
import { MODE_CHIPS, TUTOR_DISCLAIMER, TUTOR_TEXT_MAX, nextHintLevel, textLength, type ChipMode } from "@/features/ia/tutor";
import {
  dropDraftFiles,
  keepDraftFiles,
  markMounted,
  markUnmounted,
  takeDraft,
  takeDraftAttachments,
  takeStaleDraftFileIds,
} from "@/features/ia/tutorDrafts";
import { useConsentGate } from "@/features/ia/useConsentGate";
import { useTutorChat, type LastAnswer, type PendingMessage } from "@/features/ia/useTutorChat";
import type { AttachmentItem } from "@/features/rede/composer";
import { PrivateProfileNotice } from "@/features/rede/PrivateProfileNotice";
import { RestrictedBanner } from "@/features/rede/RestrictedBanner";
import { SaveToSubjectSheet } from "@/features/rede/SaveToSubjectSheet";
import { newAiPostHref } from "@/features/rede/routes";
import { useAttachments } from "@/features/rede/useAttachments";
import { canPublish } from "@/lib/participation";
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
  const consent = useConsent();
  const cards = useSubjectCards();
  // Rascunho de uma saída forçada (aceite revogado) volta ao campo uma vez, com os anexos que já subiram.
  const [text, setText] = useState(() => takeDraft(id) ?? "");
  const [draftFiles] = useState(() => takeDraftAttachments(id));
  const [materialIds, setMaterialIds] = useState<string[]>([]);
  const [saving, setSaving] = useState<string | null>(null);
  const attachments = useAttachments("mensagem", { validate: tutorAttachmentIssue, initial: draftFiles });
  // Estável para o hook do chat: a bandeja guarda a lista numa referência, então sempre vê a atual.
  const trayRef = useRef(attachments);
  trayRef.current = attachments;

  const restoreText = useCallback(
    (back: string) => setText((current) => [back, current].filter((part) => part.trim()).join("\n")),
    [],
  );
  const restoreAttachments = useCallback((items: AttachmentItem[]) => trayRef.current.restore(items), []);
  const chat = useTutorChat({
    conversationId: id,
    conversation,
    timezone,
    restoreText,
    restoreAttachments,
    onConsentRequired: gate,
  });

  // Sair sem o botão Voltar (voltar do sistema, gesto, navegar embora): os anexos já enviados e sem uso ficam
  // guardados para esta conversa e a próxima tela do Tutor apaga os de outras conversas (ver `tutorDrafts`).
  const pendingRef = useRef(chat.pending);
  pendingRef.current = chat.pending;
  const deleteFile = useDeleteFile();
  const deleteRef = useRef(deleteFile.mutate);
  deleteRef.current = deleteFile.mutate;
  // Arquivos que o "Voltar" mandou apagar: o cleanup de desmontar nunca os guarda como rascunho, tenha o
  // `DELETE` dado certo ou não (409: a mensagem foi gravada tarde e o arquivo está em uso, não é rascunho).
  const discardedIds = useRef(new Set<string>());
  useEffect(() => {
    dropDraftFiles(id); // a bandeja desta tela está viva (o que ficou guardado já foi lido ao montar)
    markMounted(id);
    takeStaleDraftFileIds(id).forEach((fileId) => deleteRef.current(fileId, { onError: () => {} }));
    return () => {
      markUnmounted(id);
      const failed = pendingRef.current?.state === "failed" ? pendingRef.current.attachments : [];
      keepDraftFiles(
        id,
        [...trayRef.current.getItems(), ...failed].filter((a) => !a.fileId || !discardedIds.current.has(a.fileId)),
      );
    };
  }, [id]);

  const messages = useMemo(() => conversation.data?.messages ?? [], [conversation.data]);
  const detail = conversation.data;
  const hasContext = messages.length > 0 || !!detail?.question_id || !!detail?.subject_id;

  const goBack = () => {
    // Anexos que subiram e não foram usados (na bandeja ou na mensagem que falhou) saem do servidor: senão
    // ficam contando no teto de arquivos sem uso. Em uso (mensagem que chegou mesmo assim), o servidor recusa
    // a exclusão (409) e nada se perde. Os de um envio incerto não: o servidor pode estar prestes a usá-los,
    // então o cleanup de desmontar os guarda como rascunho desta conversa.
    const keep = chat.uncertainFileIds();
    if (chat.pending?.state === "failed" && !chat.pending.uncertain) attachments.restore(chat.pending.attachments);
    attachments.getItems().forEach((a) => a.fileId && !keep.has(a.fileId) && discardedIds.current.add(a.fileId));
    attachments.discardAll(keep);
    if (router.canGoBack()) router.back();
    else router.replace(tutorHref());
  };

  const sentFiles = attachments.items.filter((a) => a.status === "done" && a.fileId);
  const attachBlock = attachmentsBlock(attachments.items);

  /** O corpo com o que a bandeja e o material de apoio trazem. Os mesmos ids valem em qualquer repetição. */
  const withContext = (body: TutorMessageIn): TutorMessageIn => ({
    ...body,
    ...(sentFiles.length ? { file_ids: sentFiles.map((a) => a.fileId!) } : {}),
    ...(materialIds.length ? { material_ids: materialIds } : {}),
  });

  /** Os anexos passam para a mensagem (não são apagados): ela cuida deles daqui em diante. */
  function submit(body: TutorMessageIn) {
    if (!chat.submit(withContext(body), sentFiles)) return;
    setText("");
    attachments.release();
  }

  function ask(mode: ChipMode) {
    const typed = text.trim();
    const chip = MODE_CHIPS.find((c) => c.mode === mode)!;
    const body = typed || chip.text;
    if (chat.busy || attachBlock || textLength(body) > TUTOR_TEXT_MAX) return;
    submit(mode === "hint" ? { text: body, mode, hint_level: nextHintLevel(messages) } : { text: body, mode });
  }

  function sendText(body: string) {
    submit({ text: body, mode: "free" });
  }

  // "Compartilhar" abre o compositor da Rede, que é OUTRA aba: `withAnchor` deixa a lista da Rede embaixo
  // (e `unstable_settings` do `_layout` da Rede diz qual é a base), senão a aba fica presa no compositor.
  function share(message: TutorMessageOut) {
    stashShare(message.id, message.content);
    router.push(newAiPostHref(message.id), { withAnchor: true });
  }
  // A mesma regra de `rede/novo.tsx`: perfil privado não publica (o aviso abaixo explica e leva ao perfil).
  const canShare = !!me.data && canPublish(me.data);
  const lastAssistantId = [...messages].reverse().find((m) => m.role === "assistant")?.id;
  const subjectName = cards.data?.find((c) => c.subject_id === detail?.subject_id)?.name ?? null;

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
                    attachments={item.pending.attachments}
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
                <TutorBubble
                  role={message.role}
                  content={message.content}
                  files={message.files}
                  onSave={message.role === "assistant" ? () => setSaving(message.id) : undefined}
                  onShare={message.role === "assistant" && canShare ? () => share(message) : undefined}
                >
                  {answer ? <SourcesUsed sources={answer.sources} /> : null}
                  {answer?.truncated ? (
                    <Text variant="caption">A resposta foi cortada no limite de tamanho. Peça para continuar.</Text>
                  ) : null}
                  {answer?.pdfTruncated ? (
                    <Text variant="caption">Só o começo do PDF foi lido (o limite é de 20.000 caracteres).</Text>
                  ) : null}
                  {/* Quem não pode publicar vê por quê, uma vez, na última resposta (no lugar de Compartilhar). */}
                  {message.id === lastAssistantId ? (
                    <>
                      <RestrictedBanner crossTab />
                      <PrivateProfileNotice crossTab />
                    </>
                  ) : null}
                </TutorBubble>
              );
            }}
          />
        )}
        {chat.notice ? (
          <View testID="tutor-notice" style={styles.notice}>
            <ErrorText>{chat.notice}</ErrorText>
          </View>
        ) : null}
        <AttachmentTray attachments={attachments} />
        <ModeChips
          disabled={chat.busy || !!attachBlock || (!text.trim() && !hasContext && sentFiles.length === 0)}
          onPick={ask}
        />
        <TutorComposer
          text={text}
          onChangeText={setText}
          busy={chat.busy}
          hasAttachments={sentFiles.length > 0}
          blocked={attachBlock}
          onSend={sendText}
        />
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
        {detail && !notFound ? (
          <MaterialPicker
            subjectId={detail.subject_id}
            subjectName={subjectName}
            selected={materialIds}
            onChange={setMaterialIds}
            historyOn={consent.data?.use_history === true}
            onOpenPrivacy={() => router.push(privacyHref())}
          />
        ) : null}
        {content}
        {saving ? <SaveToSubjectSheet visible source={{ type: "ai", id: saving }} onClose={() => setSaving(null)} /> : null}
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
  notice: { paddingHorizontal: tokens.space.md, paddingVertical: tokens.space.sm },
  list: { flex: 1 },
  listContent: { paddingHorizontal: tokens.space.md },
  center: { flex: 1, justifyContent: "center", padding: tokens.space.md },
  thinking: { flexDirection: "row", alignItems: "center", gap: tokens.space.sm, paddingVertical: tokens.space.sm },
});
