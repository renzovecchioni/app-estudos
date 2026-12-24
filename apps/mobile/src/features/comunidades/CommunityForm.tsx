import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { useCreateCommunity } from "@/api/communities";
import type { CommunityCategory, CommunityIn, CommunityVisibility, Me } from "@/api/types";
import { useAttachments } from "@/features/rede/useAttachments";
import { canSendImage } from "@/lib/participation";
import { Button } from "@/ui/Button";
import { Chip } from "@/ui/Chip";
import { ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { CommunityImageField } from "./CommunityImageField";
import { createCommunityErrorMessage } from "./errors";
import { CATEGORY_LABEL, JOIN_POLICY_LABEL, VISIBILITY_LABEL } from "./labels";

// Os mesmos limites da API (`communities/schemas.py`).
export const MIN_NAME = 3;
export const MAX_NAME = 60;
export const MAX_DESCRIPTION = 500;

/** `community`: escolhe pública ou privada e a entrada. `group`: privada, só por convite. */
export type FormKind = "community" | "group";

/** Caracteres como a API conta (pontos de código). */
const length = (text: string): number => Array.from(text).length;

const CATEGORIES = Object.keys(CATEGORY_LABEL) as CommunityCategory[];
const VISIBILITIES = Object.keys(VISIBILITY_LABEL) as CommunityVisibility[];
const PUBLIC_POLICIES = ["open", "approval"] as const;

type Props = {
  me: Me;
  kind: FormKind;
  /** Chamado com o id da comunidade criada. */
  onCreated: (id: string) => void;
  onCancel: () => void;
};

/**
 * Formulário de criação, comum às duas opções. O servidor é quem decide o que cada pessoa pode
 * criar; aqui só se escondem as escolhas que ele recusaria (quem monta a tela já limita `kind`).
 */
export function CommunityForm({ me, kind, onCreated, onCancel }: Props) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState<CommunityCategory>("outro");
  const [visibility, setVisibility] = useState<CommunityVisibility>("public");
  const [policy, setPolicy] = useState<(typeof PUBLIC_POLICIES)[number]>("open");
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attachments = useAttachments();
  const create = useCreateCommunity();
  const submitting = useRef(false);

  const isGroup = kind === "group";
  const isPublic = !isGroup && visibility === "public";
  const image = canSendImage(me) ? attachments.items[0] : undefined;

  const nameLength = length(name.trim());
  const nameIssue =
    nameLength < MIN_NAME || nameLength > MAX_NAME
      ? `O nome precisa ter de ${MIN_NAME} a ${MAX_NAME} caracteres.`
      : null;
  const descriptionLength = length(description.trim());
  const descriptionIssue =
    descriptionLength > MAX_DESCRIPTION ? `A descrição pode ter até ${MAX_DESCRIPTION} caracteres.` : null;
  const imageIssue =
    image?.status === "failed" ? "Remova a imagem com falha ou envie de novo antes de criar." : null;
  const uploading = image?.status === "uploading";

  const edit = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setError(null);
  };

  async function submit() {
    // O ref fecha a brecha entre o toque e a re-renderização que desabilita o botão.
    if (submitting.current || uploading) return;
    setAttempted(true);
    if (nameIssue || descriptionIssue || imageIssue) return;
    submitting.current = true;
    setError(null);
    const body: CommunityIn = {
      name: name.trim(),
      category,
      visibility: isPublic ? "public" : "private",
      join_policy: isPublic ? policy : "invite",
    };
    if (description.trim()) body.description = description.trim();
    if (image?.status === "done" && image.fileId) body.image_file_id = image.fileId;
    try {
      const created = await create.mutateAsync(body);
      onCreated(created.id); // continua "enviando": nenhum toque depois do sucesso cria outra
    } catch (e) {
      setError(createCommunityErrorMessage(e));
      submitting.current = false;
    }
  }

  const pending = create.isPending;
  const label = isGroup ? "Criar grupo" : "Criar comunidade";

  return (
    <View style={styles.wrap}>
      <Button
        label="Cancelar"
        variant="ghost"
        onPress={() => {
          attachments.discardAll();
          onCancel();
        }}
      />
      <View style={styles.group}>
        <Field label="Nome" value={name} onChangeText={edit(setName)} maxLength={MAX_NAME} />
        {attempted ? <ErrorText>{nameIssue}</ErrorText> : null}
      </View>

      <View style={styles.group}>
        <Field
          label="Descrição (opcional)"
          value={description}
          onChangeText={edit(setDescription)}
          multiline
        />
        <Text variant="caption">{`${descriptionLength}/${MAX_DESCRIPTION}`}</Text>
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

      {isGroup ? (
        <Text variant="caption">Grupo privado: só entra quem for convidado.</Text>
      ) : (
        <>
          <View style={styles.group}>
            <Text variant="label">Quem pode ver</Text>
            <View style={styles.row}>
              {VISIBILITIES.map((v) => (
                <Chip
                  key={v}
                  label={VISIBILITY_LABEL[v]}
                  accessibilityLabel={`Visibilidade ${VISIBILITY_LABEL[v]}`}
                  active={v === visibility}
                  onPress={() => edit(setVisibility)(v)}
                />
              ))}
            </View>
            <Text variant="caption">
              {isPublic
                ? "Qualquer pessoa que participa da Rede encontra e vê a comunidade. Não dá para mudar depois."
                : "Só quem for convidado encontra e vê a comunidade. Não dá para mudar depois."}
            </Text>
          </View>

          <View style={styles.group}>
            <Text variant="label">Entrada</Text>
            {isPublic ? (
              <View style={styles.row}>
                {PUBLIC_POLICIES.map((p) => (
                  <Chip
                    key={p}
                    label={JOIN_POLICY_LABEL[p]}
                    active={p === policy}
                    onPress={() => edit(setPolicy)(p)}
                  />
                ))}
              </View>
            ) : (
              <Text>{JOIN_POLICY_LABEL.invite}</Text>
            )}
          </View>
        </>
      )}

      {canSendImage(me) ? <CommunityImageField attachments={attachments} /> : null}

      <ErrorText>{error ?? imageIssue}</ErrorText>
      <Button
        label={pending ? "Criando…" : label}
        disabled={pending || uploading}
        onPress={() => void submit()}
      />
      {uploading ? <Text variant="caption">Aguarde o envio da imagem.</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.md },
  group: { gap: tokens.space.sm },
  row: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
});
