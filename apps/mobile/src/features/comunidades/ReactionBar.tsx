import { Brain, Check, Heart, Laugh, PartyPopper, ThumbsUp, type LucideIcon } from "lucide-react-native";
import { Pressable, StyleSheet, View } from "react-native";

import { useReaction } from "@/api/communities";
import { socialErrorMessage } from "@/api/social";
import type { MessageOut, ReactionCode } from "@/api/types";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

/** Na ordem de `policy.REACTION_CODES`. */
const REACTIONS: { code: ReactionCode; label: string; icon: LucideIcon }[] = [
  { code: "like", label: "Curtir", icon: ThumbsUp },
  { code: "heart", label: "Amei", icon: Heart },
  { code: "laugh", label: "Engraçado", icon: Laugh },
  { code: "party", label: "Comemorar", icon: PartyPopper },
  { code: "think", label: "Fiquei pensando", icon: Brain },
  { code: "check", label: "Entendi", icon: Check },
];

type Props = {
  message: MessageOut;
  /** Por que não posso reagir (o mesmo texto do campo de envio); `null` se posso. */
  blockedReason: string | null;
};

/** As seis reações com a contagem; tocar alterna a minha. Quem reagiu nunca aparece (a API não diz). */
export function ReactionBar({ message, blockedReason }: Props) {
  const { colors } = useTheme();
  const reaction = useReaction(message.channel_id, message.id);
  return (
    <View style={styles.wrap}>
      <View style={styles.row}>
        {REACTIONS.map(({ code, label, icon: Icon }) => {
          const mine = message.my_reactions.includes(code);
          const count = message.reactions[code] ?? 0;
          // Desfazer a minha só exige ler a mensagem.
          const disabled = blockedReason !== null && !mine;
          const fg = mine ? colors.inverse : colors.ink;
          return (
            <Pressable
              key={code}
              accessibilityRole="button"
              accessibilityLabel={count ? `${label}, ${count}` : label}
              accessibilityHint={disabled ? blockedReason : undefined}
              accessibilityState={{ selected: mine, disabled }}
              disabled={disabled}
              onPress={() => reaction.mutate({ code, on: !mine })}
              style={[
                styles.button,
                { backgroundColor: mine ? colors.ink : colors.surface },
                disabled && !count && styles.disabled,
              ]}
            >
              <Icon size={18} color={fg} />
              {count ? (
                <Text variant="label" style={{ color: fg }}>
                  {count}
                </Text>
              ) : null}
            </Pressable>
          );
        })}
      </View>
      <ErrorText>{reaction.isError ? socialErrorMessage(reaction.error) : null}</ErrorText>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.xs },
  row: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.xs },
  button: {
    minHeight: tokens.touch.min,
    minWidth: tokens.touch.min,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: tokens.space.xs,
    paddingHorizontal: tokens.space.sm,
    borderRadius: tokens.radius.pill,
  },
  disabled: { opacity: 0.4 },
});
