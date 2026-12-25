import { useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { MessageCircle } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { ApiError } from "@/api/client";
import { communityKeys, flattenMessages, useCommunity, useMessages } from "@/api/communities";
import { useMe } from "@/api/productivity";
import { useChannelLive, type LiveStatus } from "@/api/realtime";
import type { ChannelOut, CommunityDetail } from "@/api/types";
import { MessageComposer } from "@/features/comunidades/MessageComposer";
import { MessageList } from "@/features/comunidades/MessageList";
import { readOnlyReason } from "@/features/comunidades/permissions";
import { communityHref } from "@/features/comunidades/routes";
import { useOutbox, type OutboxEntry, type ReplyTarget, type SharedQuestion } from "@/features/comunidades/useOutbox";
import { listErrorMessage } from "@/features/rede/PostList";
import { useAttachments } from "@/features/rede/useAttachments";
import { canSendImage } from "@/lib/participation";
import { Button } from "@/ui/Button";
import { EmptyState } from "@/ui/EmptyState";
import { ErrorState } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

const LIVE_LABEL: Record<LiveStatus, string> = {
  live: "Ao vivo",
  reconnecting: "Reconectando…",
  polling: "Atualizando a cada 10 s",
};

const is404 = (error: unknown) => error instanceof ApiError && error.status === 404;

function Center({ children }: { children: ReactNode }) {
  return <View style={styles.center}>{children}</View>;
}

function Loading({ label }: { label: string }) {
  const { colors } = useTheme();
  return (
    <Center>
      <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel={label} color={colors.ink} />
    </Center>
  );
}

/** O mesmo estado para canal inexistente, apagado, privado ou de outra comunidade: sem pistas. */
function ChannelNotFound() {
  return (
    <Center>
      <EmptyState
        icon={MessageCircle}
        title="Canal não encontrado"
        message="Ele pode ter sido apagado ou ser visível só para quem participa."
      />
    </Center>
  );
}

/** A conversa: mensagens ao vivo, as minhas a caminho e o campo de envio. */
function Conversation({ community, channel }: { community: CommunityDetail; channel: ChannelOut }) {
  const me = useMe();
  const query = useMessages(channel.id);
  // O 404 vem antes do dado: quem perdeu o canal não continua vendo as mensagens guardadas.
  const notFound = is404(query.error);
  const { status } = useChannelLive(notFound ? "" : channel.id);
  const messages = useMemo(() => flattenMessages(query.data), [query.data]);
  const { entries, sending, send, retry, discard } = useOutbox({
    communityId: community.id,
    channelId: channel.id,
    meId: me.data?.id,
    messages,
  });
  const [text, setText] = useState("");
  const [replyTo, setReplyTo] = useState<ReplyTarget | null>(null);
  const [question, setQuestion] = useState<SharedQuestion | null>(null);
  const attachments = useAttachments("mensagem");
  const { restore, discardAll } = attachments;
  // O rascunho não sobrevive à tela: sair do canal é cancelar, e os arquivos dele são apagados. As
  // funções do hook mudam a cada desenho, mas todas leem a mesma lista.
  const files = useRef({ restore, discardAll });
  useEffect(() => {
    const { discardAll: discard } = files.current;
    return discard;
  }, []);

  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query;
  const loadOlder = useCallback(() => {
    // Sem cancelar a leitura em curso: o fim da lista dispara mais de uma vez.
    if (hasNextPage) void fetchNextPage({ cancelRefetch: false });
  }, [hasNextPage, fetchNextPage]);

  /** Devolve o conteúdo ao campo; o texto vai antes do que já estiver escrito nele. */
  const edit = useCallback(
    (entry: OutboxEntry) => {
      discard(entry);
      setText((draft) => [entry.body, draft].filter((part) => part.trim()).join("\n"));
      setReplyTo((current) => current ?? entry.replyTo);
      setQuestion((current) => current ?? entry.question);
      files.current.restore(entry.attachments);
    },
    [discard],
  );

  if (notFound) return <ChannelNotFound />;

  let body;
  if (query.data) {
    // Sem o perfil não se sabe se posso escrever: até lá, só leitura e sem campo.
    const reason = me.data ? readOnlyReason(community, me.data) : null;
    body = (
      <>
        <MessageList
          messages={messages}
          entries={entries}
          me={me.data}
          role={community.my_role}
          blockedReason={me.data ? reason : "Seu perfil ainda não carregou."}
          sending={sending}
          older={
            isFetchingNextPage ? "loading" : isFetchNextPageError ? "failed" : hasNextPage ? "idle" : "none"
          }
          onLoadOlder={loadOlder}
          onReply={setReplyTo}
          onRetry={retry}
          onEdit={edit}
        />
        {me.data ? (
          <MessageComposer
            communityId={community.id}
            channel={channel}
            meId={me.data.id}
            allowImage={canSendImage(me.data)}
            attachments={attachments}
            question={question}
            onChangeQuestion={setQuestion}
            text={text}
            onChangeText={setText}
            replyTo={replyTo}
            onCancelReply={() => setReplyTo(null)}
            blockedReason={reason}
            sending={sending}
            onSend={(message) => {
              if (!send({ body: message, replyTo, attachments: attachments.items, question })) return;
              attachments.release();
              setQuestion(null);
              setText("");
              setReplyTo(null);
            }}
          />
        ) : me.isError ? (
          <ErrorState message="Não foi possível carregar seu perfil." onRetry={() => me.refetch()} />
        ) : null}
      </>
    );
  } else if (query.isError) {
    body = (
      <Center>
        <ErrorState message={listErrorMessage(query.error)} onRetry={() => query.refetch()} />
      </Center>
    );
  } else {
    body = <Loading label="Carregando mensagens" />;
  }

  return (
    <>
      <View style={styles.title}>
        <Text variant="heading" accessibilityRole="header" numberOfLines={1}>
          {`# ${channel.name}`}
        </Text>
        <Text variant="caption">{LIVE_LABEL[status]}</Text>
      </View>
      {body}
    </>
  );
}

export default function CanalScreen() {
  const router = useRouter();
  const client = useQueryClient();
  const { colors } = useTheme();
  const params = useLocalSearchParams<{ id: string; channelId: string }>();
  const id = params.id ?? "";
  const channelId = params.channelId ?? "";
  const community = useCommunity(id);
  const { refetch } = community;
  const channel = community.data?.channels.find((c) => c.id === channelId);
  // O detalhe em cache pode ser de antes de o canal existir: relê uma vez antes de negar.
  const [rechecked, setRechecked] = useState(false);
  const missing = !!community.data && !channel;
  // `refetch` resolve mesmo quando falha: só uma releitura que deu certo permite negar o canal.
  const recheck = useCallback(async () => {
    const { isSuccess } = await refetch();
    if (isSuccess) setRechecked(true);
  }, [refetch]);
  useEffect(() => {
    if (missing && !rechecked) void recheck();
  }, [missing, rechecked, recheck]);

  const lost = is404(community.error);
  useEffect(() => {
    if (lost) client.removeQueries({ queryKey: communityKeys.messages(channelId) });
  }, [lost, client, channelId]);

  let body;
  if (lost || (missing && rechecked)) {
    body = <ChannelNotFound />;
  } else if (community.data && channel) {
    body = <Conversation key={channelId} community={community.data} channel={channel} />;
  } else if (community.isError) {
    body = (
      <Center>
        <ErrorState message={listErrorMessage(community.error)} onRetry={() => void recheck()} />
      </Center>
    );
  } else {
    body = <Loading label="Carregando canal" />;
  }

  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: colors.background }]}>
      <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View style={styles.back}>
          <Button
            label="Voltar"
            variant="ghost"
            onPress={() => (router.canGoBack() ? router.back() : router.replace(communityHref(id)))}
          />
        </View>
        {body}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  back: { paddingHorizontal: tokens.space.md, paddingTop: tokens.space.md },
  title: { paddingHorizontal: tokens.space.md, paddingVertical: tokens.space.sm },
  center: { flex: 1, justifyContent: "center", padding: tokens.space.md },
});
