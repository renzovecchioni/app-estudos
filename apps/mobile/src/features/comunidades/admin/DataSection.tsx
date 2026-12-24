import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { useUpdateCommunity } from "@/api/communities";
import type { CommunityCategory, CommunityOut, CommunityPatch, Me } from "@/api/types";
import { useAttachments } from "@/features/rede/useAttachments";
import { canSendImage } from "@/lib/participation";
import { Button } from "@/ui/Button";
import { Chip } from "@/ui/Chip";
import { ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { CommunityImageField } from "../CommunityImageField";
import { MAX_DESCRIPTION, MAX_NAME, MIN_NAME } from "../CommunityForm";
import { adminErrorMessage } from "../errors";
import { CATEGORY_LABEL, JOIN_POLICY_LABEL, VISIBILITY_LABEL } from "../labels";
import { Section } from "./Section";

const CATEGORIES = Object.keys(CATEGORY_LABEL) as CommunityCategory[];
const PUBLIC_POLICIES = ["open", "approval"] as const;
const length = (text: string): number => Array.from(text).length;

type Props = { community: CommunityOut; me: Me };

/**
 * Edição dos dados (só o administrador): nome, descrição, categoria, entrada (só em pública) e imagem.
 * A visibilidade é mostrada em texto e NUNCA enviada: a API a trata como imutável. Só o que mudou
 * vai no PATCH.
 */
export function DataSection({ community, me }: Props) {
  const isPublic = community.visibility === "public";
  const [name, setName] = useState(community.name);
  const [description, setDescription] = useState(community.description ?? "");
  const [category, setCategory] = useState<CommunityCategory>(community.category);
  const [policy, setPolicy] = useState<(typeof PUBLIC_POLICIES)[number]>(
    community.join_policy === "approval" ? "approval" : "open",
  );
  const [clearImage, setClearImage] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attachments = useAttachments();
  const update = useUpdateCommunity();
  const submitting = useRef(false);

  // Sair da tela sem salvar apaga a imagem enviada: ela ainda não é de ninguém.
  const discard = useRef(attachments.discardAll);
  discard.current = attachments.discardAll;
  useEffect(() => () => discard.current(), []);

  const mayImage = canSendImage(me);
  const image = mayImage ? attachments.items[0] : undefined;
  const uploading = image?.status === "uploading";
  const imageIssue = image?.status === "failed" ? "Remova a imagem com falha ou envie de novo antes de salvar." : null;

  const trimmedName = name.trim();
  const trimmedDescription = description.trim();
  const nameIssue =
    length(trimmedName) < MIN_NAME || length(trimmedName) > MAX_NAME
      ? `O nome precisa ter de ${MIN_NAME} a ${MAX_NAME} caracteres.`
      : null;
  const descriptionIssue =
    length(trimmedDescription) > MAX_DESCRIPTION ? `A descrição pode ter até ${MAX_DESCRIPTION} caracteres.` : null;

  const patch = (): CommunityPatch => {
    const body: CommunityPatch = {};
    if (trimmedName !== community.name) body.name = trimmedName;
    if (trimmedDescription !== (community.description ?? "")) body.description = trimmedDescription || null;
    if (category !== community.category) body.category = category;
    if (isPublic && policy !== community.join_policy) body.join_policy = policy;
    if (image?.status === "done" && image.fileId) body.image_file_id = image.fileId;
    else if (clearImage) body.image_file_id = null;
    return body;
  };
  const unchanged = Object.keys(patch()).length === 0;

  const edit = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setSaved(false);
    setError(null);
  };

  async function submit() {
    if (submitting.current || uploading) return;
    setAttempted(true);
    if (nameIssue || descriptionIssue || imageIssue || unchanged) return;
    submitting.current = true;
    setError(null);
    try {
      await update.mutateAsync({ communityId: community.id, body: patch() });
      attachments.release(); // o arquivo agora é da comunidade: não se apaga
      setClearImage(false);
      setSaved(true);
    } catch (e) {
      setError(adminErrorMessage(e));
    } finally {
      submitting.current = false;
    }
  }

  const hasOldImage = community.image_file_id !== null && !image;
  return (
    <Section title="Dados">
      <View style={styles.group}>
        <Field label="Nome" value={name} onChangeText={edit(setName)} maxLength={MAX_NAME} />
        {attempted ? <ErrorText>{nameIssue}</ErrorText> : null}
      </View>
      <View style={styles.group}>
        <Field label="Descrição (opcional)" value={description} onChangeText={edit(setDescription)} multiline />
        <Text variant="caption">{`${length(trimmedDescription)}/${MAX_DESCRIPTION}`}</Text>
        <ErrorText>{descriptionIssue}</ErrorText>
      </View>

      <View style={styles.group}>
        <Text variant="label">Categoria</Text>
        <View style={styles.row}>
          {CATEGORIES.map((c) => (
            <Chip
              key={c}
              label={CATEGORY_LABEL[c]}
              accessibilityLabel={`Categoria ${CATEGORY_LABEL[c]}`}
              active={c === category}
              onPress={() => edit(setCategory)(c)}
            />
          ))}
        </View>
      </View>

      <View style={styles.group}>
        <Text variant="label">Quem pode ver</Text>
        <Text>{VISIBILITY_LABEL[community.visibility]}</Text>
        <Text variant="caption">A visibilidade não pode ser alterada depois de criada.</Text>
      </View>

      <View style={styles.group}>
        <Text variant="label">Entrada</Text>
        {isPublic ? (
          <View style={styles.row}>
            {PUBLIC_POLICIES.map((p) => (
              <Chip key={p} label={JOIN_POLICY_LABEL[p]} active={p === policy} onPress={() => edit(setPolicy)(p)} />
            ))}
          </View>
        ) : (
          <Text>{JOIN_POLICY_LABEL.invite}</Text>
        )}
      </View>

      {mayImage ? (
        <View style={styles.group}>
          {hasOldImage ? (
            clearImage ? (
              <>
                <Text variant="caption">A imagem atual será removida ao salvar.</Text>
                <Button label="Manter imagem atual" variant="ghost" onPress={() => edit(setClearImage)(false)} />
              </>
            ) : (
              <>
                <Text variant="caption">A comunidade tem uma imagem.</Text>
                <Button label="Remover imagem atual" variant="ghost" onPress={() => edit(setClearImage)(true)} />
              </>
            )
          ) : null}
          {!clearImage ? <CommunityImageField attachments={attachments} /> : null}
        </View>
      ) : null}

      <ErrorText>{error ?? imageIssue}</ErrorText>
      {saved ? <Text accessibilityRole="text">Dados salvos.</Text> : null}
      <Button
        label={update.isPending ? "Salvando…" : "Salvar alterações"}
        accessibilityLabel="Salvar alterações"
        disabled={update.isPending || uploading || unchanged}
        onPress={() => void submit()}
      />
      {uploading ? <Text variant="caption">Aguarde o envio da imagem.</Text> : null}
    </Section>
  );
}

const styles = StyleSheet.create({
  group: { gap: tokens.space.sm },
  row: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
});
