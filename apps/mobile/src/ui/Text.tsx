import { Text as RNText, type TextProps } from "react-native";

import { tokens } from "./tokens";
import { useTheme } from "./theme";

type Variant = "title" | "heading" | "body" | "label" | "caption";
type Tone = "ink" | "muted" | "onPastel" | "onPastelMuted";

const VARIANTS = {
  title: { fontFamily: tokens.font.title, fontSize: 32 },
  heading: { fontFamily: tokens.font.title, fontSize: 20 },
  body: { fontFamily: tokens.font.body, fontSize: 16 },
  label: { fontFamily: tokens.font.bodyMedium, fontSize: 14 },
  caption: { fontFamily: tokens.font.body, fontSize: 13 },
} as const;

type Props = TextProps & { variant?: Variant; tone?: Tone };

/** Texto com tipografia e cor do tema. Sobre cartão pastel use `onPastel`/`onPastelMuted`. */
export function Text({ variant = "body", tone, style, ...rest }: Props) {
  const { colors } = useTheme();
  const palette: Record<Tone, string> = {
    ink: colors.ink,
    muted: colors.muted,
    onPastel: colors.onPastel,
    onPastelMuted: colors.onPastelMuted,
  };
  const color = palette[tone ?? (variant === "caption" ? "muted" : "ink")];
  return <RNText {...rest} style={[VARIANTS[variant], { color }, style]} />;
}
