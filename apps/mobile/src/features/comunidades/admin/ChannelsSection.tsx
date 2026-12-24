import { useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { useChannels, useDeleteChannel } from "@/api/communities";
import type { ChannelOut } from "@/api/types";
import { listErrorMessage } from "@/features/rede/PostList";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { ChannelForm } from "../ChannelForm";
import { adminErrorMessage } from "../errors";
import { ChannelMembersPanel } from "./ChannelMembersPanel";
import { Section } from "./Section";
import { TwoTapButton } from "./TwoTapButton";
import { useGuard } from "./useGuard";

type Props = {
  communityId: string;
  selfId: string;
  /** Só o administrador apaga canal (`canDeleteChannel`). */
  canDelete: boolean;
};

type Editing = { kind: "new" } | { kind: "edit"; channel: ChannelOut } | null;

function ChannelAdminRow({
  communityId,
  channel,
  selfId,
  canDelete,
  onEdit,
}: Props & { channel: ChannelOut; onEdit: () => void }) {
  const remove = useDeleteChannel();
  const guard = useGuard();
  const [showMembers, setShowMembers] = useState(false);
  const isPrivate = channel.visibility === "private";
  return (
    <Card style={styles.card}>
      <View style={styles.head}>
        <View style={styles.headText}>
          <Text variant="label" numberOfLines={1}>{`# ${channel.name}`}</Text>
          {channel.topic ? (
            <Text variant="caption" numberOfLines={2}>
              {channel.topic}
            </Text>
          ) : null}
        </View>
        {isPrivate ? <Badge label="Privado" /> : null}
      </View>
      <View style={styles.actions}>
        <Button
          label="Editar"
          accessibilityLabel={`Editar canal ${channel.name}`}
          variant="ghost"
          onPress={onEdit}
        />
        {isPrivate ? (
          <Button
            label={showMembers ? "Esconder membros" : "Membros"}
            accessibilityLabel={`Membros do canal ${channel.name}`}
            variant="ghost"
            onPress={() => setShowMembers((open) => !open)}
          />
        ) : null}
      </View>
      {canDelete ? (
        <TwoTapButton
          label="Apagar canal"
          accessibilityLabel={`Apagar canal ${channel.name}`}
          question={`Apagar o canal ${channel.name} e as mensagens dele?`}
          confirmLabel="Confirmar exclusão"
          busy={remove.isPending}
          onConfirm={() => {
            remove.reset();
            guard((done) => remove.mutate({ communityId, channelId: channel.id }, { onSettled: done }));
          }}
        />
      ) : null}
      <ErrorText>{remove.isError ? adminErrorMessage(remove.error, "channel") : null}</ErrorText>
      {isPrivate && showMembers ? (
        <ChannelMembersPanel communityId={communityId} channel={channel} selfId={selfId} />
      ) : null}
    </Card>
  );
}

/** Canais que eu leio: criar, editar, ver os membros dos privados e (administrador) apagar. */
export function ChannelsSection({ communityId, selfId, canDelete }: Props) {
  const { colors } = useTheme();
  const channels = useChannels(communityId);
  const [editing, setEditing] = useState<Editing>(null);

  let body;
  if (channels.isPending) {
    body = (
      <View style={styles.center}>
        <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel="Carregando canais" color={colors.ink} />
      </View>
    );
  } else if (channels.isError) {
    body = <ErrorState message={listErrorMessage(channels.error)} onRetry={() => channels.refetch()} />;
  } else if (channels.data.length === 0) {
    body = <Text tone="muted">Nenhum canal que você possa ver.</Text>;
  } else {
    body = channels.data.map((channel) =>
      editing?.kind === "edit" && editing.channel.id === channel.id ? (
        <Card key={channel.id} style={styles.card}>
          <ChannelForm
            communityId={communityId}
            selfId={selfId}
            channel={channel}
            onDone={() => setEditing(null)}
            onCancel={() => setEditing(null)}
          />
        </Card>
      ) : (
        <ChannelAdminRow
          key={channel.id}
          communityId={communityId}
          selfId={selfId}
          canDelete={canDelete}
          channel={channel}
          onEdit={() => setEditing({ kind: "edit", channel })}
        />
      ),
    );
  }

  return (
    <Section title="Canais">
      {body}
      {editing?.kind === "new" ? (
        <Card style={styles.card}>
          <ChannelForm
            communityId={communityId}
            selfId={selfId}
            onDone={() => setEditing(null)}
            onCancel={() => setEditing(null)}
          />
        </Card>
      ) : (
        <Button label="Novo canal" onPress={() => setEditing({ kind: "new" })} />
      )}
    </Section>
  );
}

const styles = StyleSheet.create({
  center: { padding: tokens.space.lg, alignItems: "center" },
  card: { gap: tokens.space.md, padding: tokens.space.md },
  head: { flexDirection: "row", alignItems: "center", gap: tokens.space.sm },
  headText: { flex: 1, gap: tokens.space.xs },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
});
