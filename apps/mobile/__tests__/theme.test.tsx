import { renderHook } from "@testing-library/react-native";
import type { ReactNode } from "react";
import * as RN from "react-native";

import { darkColors, lightColors, ThemeProvider, useTheme, useThemedStyles, type Colors } from "@/ui/theme";

const wrap = (scheme?: "light" | "dark") =>
  function Wrapper({ children }: { children: ReactNode }) {
    return <ThemeProvider scheme={scheme}>{children}</ThemeProvider>;
  };

afterEach(() => jest.restoreAllMocks());

test("useTheme sem provider usa o tema claro", async () => {
  const { result } = await renderHook(() => useTheme());
  expect(result.current.scheme).toBe("light");
  expect(result.current.colors.ink).toBe("#111111");
});

test("provider com scheme dark entrega a paleta escura", async () => {
  const { result } = await renderHook(() => useTheme(), { wrapper: wrap("dark") });
  expect(result.current.scheme).toBe("dark");
  expect(result.current.colors.background).toBe("#121212");
});

test("provider sem scheme segue o sistema (dark) e trata nulo como claro", async () => {
  const spy = jest.spyOn(RN, "useColorScheme").mockReturnValue("dark");
  const dark = await renderHook(() => useTheme(), { wrapper: wrap() });
  expect(dark.result.current.scheme).toBe("dark");
  spy.mockReturnValue(null);
  const none = await renderHook(() => useTheme(), { wrapper: wrap() });
  expect(none.result.current.scheme).toBe("light");
});

test("useThemedStyles recalcula quando o tema muda e reaproveita quando não muda", async () => {
  const factory = jest.fn((c: Colors) => ({ title: { color: c.ink } }));
  const { result, rerender } = await renderHook(() => useThemedStyles(factory), { wrapper: wrap("light") });
  expect(result.current.title.color).toBe(lightColors.ink);
  await rerender({});
  expect(factory).toHaveBeenCalledTimes(1);
  const dark = await renderHook(() => useThemedStyles(factory), { wrapper: wrap("dark") });
  expect(dark.result.current.title.color).toBe(darkColors.ink);
});

// --- contraste WCAG ---
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe.each([
  ["claro", lightColors],
  ["escuro", darkColors],
] as const)("contraste no tema %s", (_name, c) => {
  const pairs: [string, string, string][] = [
    ["ink/background", c.ink, c.background],
    ["ink/surface", c.ink, c.surface],
    ["muted/background", c.muted, c.background],
    ["muted/surface", c.muted, c.surface],
    ["link/background", c.link, c.background],
    ["tabInactive/background", c.tabInactive, c.background],
    ["inverse/ink", c.inverse, c.ink],
    ["right.fg/right.bg", c.right.fg, c.right.bg],
    ["wrong.fg/wrong.bg", c.wrong.fg, c.wrong.bg],
    ["danger/background", c.danger, c.background],
    ["danger/surface", c.danger, c.surface],
    ...Object.entries(c.pastel).map(([n, bg]) => [`onPastel/${n}`, c.onPastel, bg] as [string, string, string]),
    ...Object.entries(c.pastel).map(([n, bg]) => [`onPastelMuted/${n}`, c.onPastelMuted, bg] as [string, string, string]),
  ];
  test.each(pairs)("%s tem pelo menos 4,5:1", (_label, fg, bg) => {
    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });
});

describe.each([
  ["claro", lightColors],
  ["escuro", darkColors],
] as const)("marcas de gráfico no tema %s", (_name, c) => {
  const marks = Object.entries(c.chart);
  test.each(marks)("chart.%s tem pelo menos 3:1 contra background e surface", (_k, color) => {
    expect(contrast(color, c.background)).toBeGreaterThanOrEqual(3);
    expect(contrast(color, c.surface)).toBeGreaterThanOrEqual(3);
  });
});
