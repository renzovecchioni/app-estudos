import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useColorScheme } from "react-native";

export type Colors = {
  background: string;
  surface: string;
  /** Texto principal sobre `background` e `surface`. */
  ink: string;
  /** Texto sobre superfícies `ink` (botão primário, chip ativo). */
  inverse: string;
  muted: string;
  border: string;
  link: string;
  /** Texto sobre qualquer cartão pastel: sempre escuro, nos dois temas. */
  onPastel: string;
  /** Texto secundário sobre cartão pastel. */
  onPastelMuted: string;
  /** Texto de erro sobre `background`/`surface`. */
  danger: string;
  tabInactive: string;
  pastel: { blue: string; yellow: string; mint: string; pink: string; lilac: string; peach: string };
  right: { fg: string; bg: string };
  wrong: { fg: string; bg: string };
  /** Marcas de gráfico sobre `background`/`surface` (não sobre pastel): contraste ≥ 3:1. */
  chart: { bar: string; right: string; wrong: string };
};

// Pastéis e pares certo/errado são os mesmos nos dois temas: o texto sobre eles é sempre escuro.
const shared = {
  onPastel: "#111111",
  onPastelMuted: "#55554F",
  pastel: {
    blue: "#BFD4FF",
    yellow: "#FFE27A",
    mint: "#B9EBD3",
    pink: "#FFC7D6",
    lilac: "#D9CCFF",
    peach: "#FFD9B8",
  },
  right: { fg: "#14663F", bg: "#C9F0DC" },
  wrong: { fg: "#9E2A1F", bg: "#FFD6DC" },
} as const;

export const lightColors: Colors = {
  ...shared,
  background: "#FFFFFF",
  tabInactive: "#6B6B65",
  surface: "#F4F3EE",
  ink: "#111111",
  inverse: "#FFFFFF",
  muted: "#55554F",
  border: "#D9D8D0",
  link: "#2B3FBF",
  danger: "#9E2A1F",
  chart: { bar: "#2B3FBF", right: "#14663F", wrong: "#9E2A1F" },
};

export const darkColors: Colors = {
  ...shared,
  background: "#121212",
  tabInactive: "#8A8A84",
  surface: "#1E1E1C",
  ink: "#F4F3EE",
  inverse: "#111111",
  muted: "#B5B5AE",
  border: "#3A3A36",
  link: "#9DB0FF",
  danger: "#FF8A7A",
  chart: { bar: "#9DB0FF", right: "#5FD08F", wrong: "#FF8A7A" },
};

/** Pastéis iguais nos dois temas (usados também para a cor estável de cada disciplina). */
export const pastelPalette = shared.pastel;

type Scheme = "light" | "dark";
type Theme = { colors: Colors; scheme: Scheme };

const palettes: Record<Scheme, Colors> = { light: lightColors, dark: darkColors };
const ThemeContext = createContext<Theme>({ colors: lightColors, scheme: "light" });

export function ThemeProvider({ children, scheme }: { children: ReactNode; scheme?: Scheme }) {
  const system = useColorScheme();
  const active: Scheme = scheme ?? (system === "dark" ? "dark" : "light");
  const value = useMemo<Theme>(() => ({ colors: palettes[active], scheme: active }), [active]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

/** Fora de um ThemeProvider devolve o tema claro, para não quebrar telas isoladas. */
export function useTheme(): Theme {
  return useContext(ThemeContext);
}

/** Estilos que dependem das cores; recalculados só quando o tema muda. */
export function useThemedStyles<T>(factory: (c: Colors) => T): T {
  const { colors } = useTheme();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a fábrica é estável por contrato
  return useMemo(() => factory(colors), [colors]);
}
