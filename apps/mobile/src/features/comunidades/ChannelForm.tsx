import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { useCreateChannel, useUpdateChannel } from "@/api/communities";
import type { ChannelIn, ChannelOut, ChannelPatch, CommunityVisibility } from "@/api/types";
import { Button } from "@/ui/Button";
import { Chip } from "@/ui/Chip";
import { ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { MemberList } from "./admin/MemberList";
import { personHandle, personName } from "./admin/PersonRow";
import { adminErrorMessage } from "./errors";

// Os mesmos limites da API (`communities/schemas.py`).
export const MAX_CHANNEL_NAME = 40;
export const MAX_TOPIC = 200;

const length = (text: string): number => Array.from(text).length;

type Props = {
  communityId: string;
  /** Quem cria ou edita: já entra no canal privado, então não aparece na escolha. */
  selfId: string;
  /** Sem `channel`, cria. */
  channel?: ChannelOut;
  onDone: () => void;
  onCancel: () => void;
};

/**
 * Cria ou edita um canal: nome, tópico, público ou privado e, para privado, quem entra. A escolha de
 * membros só aparece quando a API a aceita: ao criar e ao tornar privado um canal público (depois,
 * as pessoas entram e saem uma a uma pelo painel de membros). Só o que mudou vai na edição.
 */
export function ChannelForm({ communityId, selfId, channel, onDone, onCancel }: Props) {
  const [name, setName] = useState(channel?.name ?? "");
  const [topic, setTopic] = useState(channel?.topic ?? "");
  const [visibility, setVisibility] = useState<CommunityVisibility>(channel?.visibility ?? "public");
  const [chosen, setChosen] = useState<string[]>([]);
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = useCreateChannel();
  const update = useUpdateChannel();
  const submitting = useRef(false);

  const editing = channel !== undefined;
  const becomesPrivate = visibility === "private" && (!editing || channel.visibility === "public");
  const trimmedName = name.trim();
  const trimmedTopic = topic.trim();
  const nameIssue =
    length(trimmedName) < 1 || length(trimmedName) > MAX_CHANNEL_NAME
      ? `O nome do canal precisa ter de 1 a ${MAX_CHANNEL_NAME} caracteres.`
      : null;
  const topicIssue = length(trimmedTopic) > MAX_TOPIC ? `O tópico pode ter até ${MAX_TOPIC} caracteres.` : null;

  /** O corpo do PATCH: só o que mudou. Vazio quando nada mudou. */
  const patch = (): ChannelPatch => {
    if (!channel) return {};
    const body: ChannelPatch = {};
    if (trimmedName !== channel.name) body.name = trimmedName;
    if (trimmedTopic !== (channel.topic ?? "")) body.topic = trimmedTopic || null;
    if (becomesPrivate) {
      body.visibility = "private";
      body.member_ids = chosen;
    } else if (visibility === "public" && channel.visibility === "private") {
      body.visibility = "public";
    }
    return body;
  };
  const unchanged = editing && Object.keys(patch()).length === 0;

  const edit = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setError(null);
  };
  const toggle = (id: string) => edit(setChosen)(chosen.includes(id) ? chosen.filter((c) => c !== id) : [...chosen, id]);

  async function submit() {
    if (submitting.current) return;
    setAttempted(true);
    if (nameIssue || topicIssue || unchanged) return;
    submitting.current = true;
    setError(null);
    try {
      if (channel) {
        await update.mutateAsync({ communityId, channelId: channel.id, body: patch() });
      } else {
        const body: ChannelIn = { name: trimmedName, visibility };
        if (trimmedTopic) body.topic = trimmedTopic;
        if (visibility === "private") body.member_ids = chosen;
        await create.mutateAsync({ communityId, body });
      }
      onDone(); // continua "enviando": um toque depois do sucesso não repete
    } catch (e) {
      setError(adminErrorMessage(e, "channel"));
      submitting.current = false;
    }
  }

  const pending = create.isPending || update.isPending;
  return (
    <View style={styles.wrap}>
      <View style={styles.group}>
        <Field label="Nome do canal" value={name} onChangeText={edit(setName)} />
        {attempted ? <ErrorText>{nameIssue}</ErrorText> : null}
      </View>
      <View style={styles.group}>
        <Field label="Tópico (opcional)" value={topic} onChangeText={edit(setTopic)} multiline />
        <ErrorText>{topicIssue}</ErrorText>
      </View>

      <View style={styles.group}>
        <Text variant="label">Quem lê</Text>
        <View style={styles.row}>
          <Chip
            label="Público"
            accessibilityLabel="Canal público"
            active={visibility === "public"}
            onPress={() => edit(setVisibility)("public")}
          />
          <Chip
            label="Privado"
            accessibilityLabel="Canal privado"
            active={visibility === "private"}
            onPress={() => edit(setVisibility)("private")}
          />
        </View>
        <Text variant="caption">
          {visibility === "private"
            ? "Só quem for escolhido e os administradores leem este canal. Você entra automaticamente."
            : "Todos os membros da comunidade leem este canal."}
        </Text>
      </View>

      {becomesPrivate ? (
        <View style={styles.group}>
          <Text variant="label">Quem entra no canal</Text>
          <MemberList
            communityId={communityId}
            keep={(m) => m.id !== selfId}
            empty="Não há outros membros para escolher."
            action={(m) => (
              <Chip
                label={chosen.includes(m.id) ? "Incluído" : "Incluir"}
                accessibilityLabel={`Incluir ${personHandle(m) || personName(m)}`}
                active={chosen.includes(m.id)}
                onPress={() => toggle(m.id)}
              />
            )}
          />
        </View>
      ) : null}

      <ErrorText>{error}</ErrorText>
      <Button
        label={editing ? "Salvar canal" : "Criar canal"}
        disabled={pending || unchanged}
        onPress={() => void submit()}
      />
      <Button label="Cancelar" variant="ghost" disabled={pending} onPress={onCancel} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.md },
  group: { gap: tokens.space.sm },
  row: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
});
