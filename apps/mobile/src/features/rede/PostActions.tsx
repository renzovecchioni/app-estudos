import { Bookmark, FolderInput, Heart, Share2, type LucideIcon } from "lucide-react-native";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { socialErrorMessage, useToggleSaved, useToggleSupport } from "@/api/social";
import type { PostOut } from "@/api/types";
import { canShare, sharePost } from "@/lib/share";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { PostMenu } from "./PostMenu";
import { SaveToSubjectSheet } from "./SaveToSubjectSheet";

type ActionProps = { label: string; icon: LucideIcon; onPress: () => void; selected?: boolean };

/** Botão de ação com ícone e texto; o estado ligado também muda o fundo e vai em `selected`. */
function ActionButton({ label, icon: Icon, onPress, selected }: ActionProps) {
  const { colors } = useTheme();
  const fg = selected ? colors.inverse : colors.ink;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={selected === undefined ? undefined : { selected }}
      onPress={onPress}
      style={[styles.action, { backgroundColor: selected ? colors.ink : colors.surface }]}
    >
      <Icon size={20} color={fg} fill={selected ? fg : "none"} />
      <Text variant="label" style={{ color: fg }}>
        {label}
      </Text>
    </Pressable>
  );
}

type Props = {
  post: PostOut;
  /** `null` enquanto o perfil não carregou: sem saber se é o autor, o menu não aparece. */
  isOwn: boolean | null;
  onLeave: () => void;
};

/** Apoiar, Salvar, Salvar na matéria, Compartilhar (só público) e Menu. Apoiar e salvar valem para todos. */
export function PostActions({ post, isOwn, onLeave }: Props) {
  const support = useToggleSupport();
  const saved = useToggleSaved();
  const [sheet, setSheet] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);

  async function share() {
    setShareError(null);
    try {
      await sharePost(post);
    } catch {
      setShareError("Não foi possível compartilhar agora.");
    }
  }

  const error = support.isError ? support.error : saved.isError ? saved.error : null;

  return (
    <View style={styles.wrap}>
      <View style={styles.row}>
        <ActionButton
          label="Apoiar"
          icon={Heart}
          selected={post.supported_by_me}
          onPress={() => support.mutate({ postId: post.id, supported: !post.supported_by_me })}
        />
        <ActionButton
          label="Salvar"
          icon={Bookmark}
          selected={post.saved_by_me}
          onPress={() => saved.mutate({ postId: post.id, saved: !post.saved_by_me })}
        />
        <ActionButton label="Salvar na matéria" icon={FolderInput} onPress={() => setSheet(true)} />
        {canShare(post) ? <ActionButton label="Compartilhar" icon={Share2} onPress={share} /> : null}
        {isOwn === null ? null : <PostMenu post={post} isOwn={isOwn} onLeave={onLeave} />}
      </View>
      <ErrorText>{error ? socialErrorMessage(error) : shareError}</ErrorText>
      <SaveToSubjectSheet postId={post.id} visible={sheet} onClose={() => setSheet(false)} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.sm },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: tokens.space.sm },
  action: {
    minHeight: tokens.touch.min,
    flexDirection: "row",
    alignItems: "center",
    gap: tokens.space.xs,
    paddingHorizontal: tokens.space.md,
    borderRadius: tokens.radius.pill,
  },
});
