import { StyleSheet, View } from "react-native";

import { useChannelMember, useChannelMembers } from "@/api/communities";
import type { ChannelOut } from "@/api/types";
import { listErrorMessage } from "@/features/rede/PostList";
import { Button } from "@/ui/Button";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { adminErrorMessage } from "../errors";
import { MemberList } from "./MemberList";
import { PersonRow, personHandle } from "./PersonRow";
import { TwoTapButton } from "./TwoTapButton";
import { useGuard } from "./useGuard";

type Props = { communityId: string; channel: ChannelOut; selfId: string };

/**
 * Quem lê um canal privado: tirar e pôr uma pessoa de cada vez. Quem se tira do canal (um moderador)
 * deixa de lê-lo, por isso pede confirmação; o administrador continua lendo todos os canais.
 */
export function ChannelMembersPanel({ communityId, channel, selfId }: Props) {
  const inside = useChannelMembers(channel.id);
  const change = useChannelMember();
  const guard = useGuard();
  const set = (userId: string, inChannel: boolean) => {
    change.reset();
    guard((done) => change.mutate({ communityId, channelId: channel.id, userId, inChannel }, { onSettled: done }));
  };

  let list;
  if (inside.isPending) {
    list = <Text tone="muted">Carregando membros do canal…</Text>;
  } else if (inside.isError) {
    list = <ErrorState message={listErrorMessage(inside.error)} onRetry={() => inside.refetch()} />;
  } else if (inside.data.public) {
    list = <Text tone="muted">Este canal agora é público: todos os membros da comunidade leem.</Text>;
  } else {
    const ids = new Set(inside.data.items.map((p) => p.id));
    list = (
      <>
        {inside.data.items.length === 0 ? <Text tone="muted">Ninguém foi escolhido para este canal.</Text> : null}
        {inside.data.items.map((p) => (
          <PersonRow key={p.id} person={p}>
            {p.id === selfId ? (
              <TwoTapButton
                label="Sair do canal"
                question="Você deixa de ler este canal e só volta se um administrador ou moderador do canal te adicionar."
                confirmLabel="Confirmar saída do canal"
                busy={change.isPending}
                onConfirm={() => set(p.id, false)}
              />
            ) : (
              <Button
                label="Remover"
                accessibilityLabel={`Remover ${personHandle(p)} do canal`}
                variant="ghost"
                disabled={change.isPending}
                onPress={() => set(p.id, false)}
              />
            )}
          </PersonRow>
        ))}
        <Text variant="label">Adicionar ao canal</Text>
        <MemberList
          communityId={communityId}
          keep={(m) => m.id !== selfId && !ids.has(m.id)}
          empty="Todos os membros já estão no canal."
          action={(m) => (
            <Button
              label="Adicionar"
              accessibilityLabel={`Adicionar ${personHandle(m)}`}
              disabled={change.isPending}
              onPress={() => set(m.id, true)}
            />
          )}
        />
      </>
    );
  }

  return (
    <View style={styles.box}>
      <Text variant="label">{`Membros de # ${channel.name}`}</Text>
      {list}
      <ErrorText>{change.isError ? adminErrorMessage(change.error) : null}</ErrorText>
    </View>
  );
}

const styles = StyleSheet.create({ box: { gap: tokens.space.sm } });
