import { Pressable, StyleSheet, View } from "react-native";

import type { Me } from "@/api/types";
import { ADULT_ONLY_TEXT } from "@/lib/participation";
import { Text } from "@/ui/Text";
import { useThemedStyles, type Colors } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

type Visibility = Me["profile_visibility"];

const OPTIONS: { value: Visibility; label: string; hint: string; adultOnly: boolean }[] = [
  { value: "private", label: "Privado", hint: "Só você vê o seu perfil.", adultOnly: false },
  { value: "followers", label: "Só seguidores", hint: "Quem você aceitar vê as suas publicações.", adultOnly: true },
  { value: "public", label: "Público", hint: "Qualquer pessoa vê o seu perfil.", adultOnly: true },
];

type Props = {
  value: Visibility;
  onChange: (next: Visibility) => void;
  /** Menor restrito (ou sem data de nascimento): só Privado. O servidor recusa o resto de qualquer forma. */
  restricted: boolean;
};

/** Quem pode ver o perfil: Privado, Só seguidores ou Público. */
export function VisibilityPicker({ value, onChange, restricted }: Props) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.box} accessibilityRole="radiogroup">
      <Text variant="label">Visibilidade do perfil</Text>
      {OPTIONS.map((option) => {
        const disabled = restricted && option.adultOnly;
        const checked = value === option.value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ checked, disabled }}
            disabled={disabled}
            onPress={() => {
              if (!disabled) onChange(option.value);
            }}
            style={[styles.option, checked && styles.checked, disabled && styles.disabled]}
          >
            <Text variant="label">{option.label}</Text>
            <Text variant="caption">{option.hint}</Text>
          </Pressable>
        );
      })}
      {restricted ? <Text variant="caption">{ADULT_ONLY_TEXT}</Text> : null}
    </View>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    box: { gap: tokens.space.sm },
    option: {
      minHeight: tokens.touch.button,
      justifyContent: "center",
      gap: 2,
      padding: tokens.space.md,
      borderRadius: tokens.radius.option,
      backgroundColor: c.surface,
      borderWidth: 2,
      borderColor: "transparent",
    },
    checked: { borderColor: c.ink },
    disabled: { opacity: 0.5 },
  });
