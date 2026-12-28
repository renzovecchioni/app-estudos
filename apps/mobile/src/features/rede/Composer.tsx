import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { useTopics } from "@/api/hooks";
import { useSubjectCards } from "@/api/learn";
import { useCreatePost } from "@/api/social";
import type { Me, PostVisibility } from "@/api/types";
import { AiBadge } from "@/features/ia/AiBadge";
import { newClientId } from "@/lib/stopwatch";
import { Button } from "@/ui/Button";
import { Chip } from "@/ui/Chip";
import { ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { AchievementPanel } from "./AchievementPanel";
import { AttachmentsSection } from "./AttachmentsSection";
import { CommunityPicker, communityGone, usePublishableCommunities } from "./CommunityPicker";
import { QuestionEditor } from "./QuestionEditor";
import {
  AI_SHARE_KINDS,
  KINDS,
  MAX_BODY,
  MAX_TITLE,
  buildPost,
  draftIssues,
  emptyQuestion,
  length,
  publishErrorMessage,
  type Draft,
} from "./composer";
import { useAchievementProgress } from "./useAchievementProgress";
import { useAttachments } from "./useAttachments";

const VISIBILITY: { value: PostVisibility; label: string }[] = [
  { value: "public", label: "Qualquer pessoa" },
  { value: "followers", label: "Só seguidores" },
];

function TopicPicker({ subjectId, value, onChange }: { subjectId: string; value: string | null; onChange: (id: string | null) => void }) {
  const topics = useTopics(subjectId);
  if (!topics.data || topics.data.length === 0) return null;
  return (
    <View style={styles.group}>
      <Text variant="label">Assunto (opcional)</Text>
      <View style={styles.row}>
        <Chip label="Sem assunto" accessibilityLabel="Sem assunto" active={value === null} onPress={() => onChange(null)} />
        {topics.data.map((t) => (
          <Chip
            key={t.id}
            label={t.name}
            accessibilityLabel={`Assunto ${t.name}`}
            active={t.id === value}
            onPress={() => onChange(t.id)}
          />
        ))}
      </View>
    </View>
  );
}

function SubjectPicker({ draft, onChange }: { draft: Draft; onChange: (patch: Partial<Draft>) => void }) {
  const cards = useSubjectCards();
  if (cards.isError) {
    return <Text variant="caption">Não foi possível carregar suas matérias. Você pode publicar sem matéria.</Text>;
  }
  if (!cards.data || cards.data.length === 0) return null;
  return (
    <>
      <View style={styles.group}>
        <Text variant="label">Matéria (opcional)</Text>
        <View style={styles.row}>
          <Chip
            label="Sem matéria"
            accessibilityLabel="Sem matéria"
            active={draft.subjectId === null}
            onPress={() => onChange({ subjectId: null, topicId: null })}
          />
          {cards.data.map((s) => (
            <Chip
              key={s.subject_id}
              label={s.name}
              accessibilityLabel={`Matéria ${s.name}`}
              active={s.subject_id === draft.subjectId}
              // Trocar a matéria limpa o assunto: ele só vale dentro da matéria.
              onPress={() => draft.subjectId !== s.subject_id && onChange({ subjectId: s.subject_id, topicId: null })}
            />
          ))}
        </View>
      </View>
      {draft.subjectId ? (
        <TopicPicker subjectId={draft.subjectId} value={draft.topicId} onChange={(topicId) => onChange({ topicId })} />
      ) : null}
    </>
  );
}

type Props = {
  me: Me;
  /** Volta ao feed. */
  onDone: () => void;
  /** Resposta da IA que originou o texto (aba IA, "Compartilhar"): preenche o campo e leva o id ao servidor. */
  aiShare?: { messageId: string; text: string } | null;
};

/** Formulário de nova publicação (só para quem pode publicar). */
export function Composer({ me, onDone, aiShare }: Props) {
  const { colors } = useTheme();
  const fixedAudience = me.profile_visibility === "followers";
  const [draft, setDraft] = useState<Draft>({
    kind: "text",
    title: "",
    body: aiShare?.text ?? "",
    visibility: fixedAudience ? "followers" : "public",
    subjectId: null,
    topicId: null,
    question: emptyQuestion(),
    achievementType: "streak",
    communityId: null,
  });
  const [error, setError] = useState<string | null>(null);
  const attachments = useAttachments();
  const progress = useAchievementProgress(draft.achievementType, draft.kind === "achievement");
  const create = useCreatePost();
  const submitting = useRef(false);
  // A chave de idempotência vale para um conteúdo: repetir sem mudar nada não publica duas vezes, e o
  // que foi editado depois de uma falha é outra publicação (com a mesma chave viria a antiga).
  const lastSent = useRef<{ content: string; clientId: string } | null>(null);

  // Editar qualquer campo apaga o erro da tentativa anterior.
  const update = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setError(null);
  };

  const visibility: PostVisibility = fixedAudience ? "followers" : draft.visibility;
  const effective: Draft = { ...draft, visibility };
  const communities = usePublishableCommunities();
  const issues = draftIssues(effective, { attachments: attachments.items, achievementIssue: progress.issue });
  if (communityGone(communities, draft.communityId)) {
    issues.push("Escolha outra comunidade ou “Nenhuma” para publicar.");
  }
  const { kind } = draft;
  const bodyLength = length(draft.body);
  const pending = create.isPending;

  async function submit() {
    // O ref fecha a brecha entre o toque e a re-renderização que desabilita o botão.
    if (submitting.current || issues.length > 0) return;
    submitting.current = true;
    setError(null);
    try {
      const post = buildPost(effective, attachments.items, aiShare?.messageId);
      const content = JSON.stringify(post);
      if (lastSent.current?.content !== content) lastSent.current = { content, clientId: newClientId() };
      await create.mutateAsync({ ...post, client_id: lastSent.current.clientId });
      onDone(); // continua "enviando": nenhum toque depois do sucesso cria outro post
    } catch (e) {
      setError(publishErrorMessage(e, draft));
      submitting.current = false;
    }
  }

  return (
    <View style={styles.wrap}>
      <Button
        label="Cancelar"
        variant="ghost"
        onPress={() => {
          attachments.discardAll();
          onDone();
        }}
      />
      <Text variant="title" accessibilityRole="header">
        Nova publicação
      </Text>
      <View style={styles.group}>
        <Text variant="label">Tipo de publicação</Text>
        <View style={styles.row}>
          {KINDS.map((k) => (
            <Chip key={k.value} label={k.label} active={k.value === kind} onPress={() => update({ kind: k.value })} />
          ))}
        </View>
      </View>

      {kind !== "question" ? (
        <Field label="Título" value={draft.title} onChangeText={(title) => update({ title })} maxLength={MAX_TITLE} />
      ) : null}

      {aiShare && AI_SHARE_KINDS.includes(kind) ? (
        <View style={styles.group}>
          <AiBadge />
          <Text variant="caption">
            Este texto veio de uma resposta da IA. Revise e edite antes de publicar: a publicação será publicada
            com o aviso “Contém conteúdo gerado por IA”.
          </Text>
        </View>
      ) : null}

      {kind !== "question" && kind !== "achievement" ? (
        <View style={styles.group}>
          <Field label="Texto da publicação" value={draft.body} onChangeText={(body) => update({ body })} multiline />
          <Text variant="caption" style={bodyLength > MAX_BODY ? { color: colors.danger } : undefined}>
            {`${bodyLength}/${MAX_BODY}`}
          </Text>
          {bodyLength > MAX_BODY ? <ErrorText>{`O texto passa de ${MAX_BODY} caracteres.`}</ErrorText> : null}
        </View>
      ) : null}

      {kind === "question" ? (
        <QuestionEditor value={draft.question} onChange={(question) => update({ question })} />
      ) : null}

      {kind === "achievement" ? (
        <AchievementPanel type={draft.achievementType} onChange={(achievementType) => update({ achievementType })} progress={progress} />
      ) : null}

      <SubjectPicker draft={draft} onChange={update} />

      <CommunityPicker options={communities} value={draft.communityId} onChange={(communityId) => update({ communityId })} />

      <AttachmentsSection attachments={attachments} />

      <View style={styles.group}>
        <Text variant="label">Quem pode ver</Text>
        {fixedAudience ? (
          <>
            <Text>Só seguidores</Text>
            <Text variant="caption">Seu perfil é só para seguidores; suas publicações também.</Text>
          </>
        ) : (
          <View style={styles.row}>
            {VISIBILITY.map((v) => (
              <Chip key={v.value} label={v.label} active={v.value === visibility} onPress={() => update({ visibility: v.value })} />
            ))}
          </View>
        )}
      </View>

      <ErrorText>{error}</ErrorText>
      <Button
        label={pending ? "Publicando…" : "Publicar"}
        disabled={pending || issues.length > 0}
        onPress={() => void submit()}
      />
      {issues.length > 0 ? <Text variant="caption">{issues[0]}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.md },
  group: { gap: tokens.space.sm },
  row: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
});
