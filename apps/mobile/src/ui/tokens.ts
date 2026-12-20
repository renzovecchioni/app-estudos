export const tokens = {
  colors: {
    background: "#FFFFFF",
    surface: "#F4F3EE",
    ink: "#111111",
    link: "#2B3FBF",
    pastel: {
      blue: "#BFD4FF",
      yellow: "#FFE27A",
      mint: "#B9EBD3",
      pink: "#FFC7D6",
      lilac: "#D9CCFF",
      peach: "#FFD9B8",
    },
    right: { fg: "#1F8F5F", bg: "#C9F0DC" },
    wrong: { fg: "#C0392B", bg: "#FFD6DC" },
  },
  radius: { card: 24, option: 16, pill: 999 },
  space: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 },
  touch: { min: 44, button: 52 },
  font: {
    title: "BricolageGrotesque_700Bold",
    titleMedium: "BricolageGrotesque_600SemiBold",
    body: "Inter_400Regular",
    bodyMedium: "Inter_500Medium",
    bodyBold: "Inter_700Bold",
  },
} as const;
