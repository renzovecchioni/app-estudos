import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react-native";
import { useEffect, useState, type EffectCallback, type ReactElement } from "react";

import { SessionProvider } from "@/api/session";
import { ThemeProvider } from "@/ui/theme";

// Consultas com `gcTime` próprio (ex.: URL de arquivo) deixam um timer vivo que impede o Jest de sair.
const clients: QueryClient[] = [];
afterEach(() => clients.splice(0).forEach((c) => c.clear()));

export const router = { replace: jest.fn(), push: jest.fn(), back: jest.fn() };

/** Renderiza uma tela com os providers reais (React Query e sessão). */
export async function renderScreen(ui: ReactElement, opts: { scheme?: "light" | "dark" } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  clients.push(client);
  const result = await render(
    <QueryClientProvider client={client}>
      <ThemeProvider scheme={opts.scheme ?? "light"}>
        <SessionProvider>{ui}</SessionProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return { ...result, client };
}

// --- foco da tela -----------------------------------------------------------------------------
// O `useFocusEffect` do expo-router roda o efeito ao montar e toda vez que a tela volta a ficar em
// foco. Aqui `focusScreen()` simula esse retorno ao foco (trocar de aba, voltar de outra tela).
const focusListeners = new Set<() => void>();

/** Troca real do `useFocusEffect` do expo-router nos testes (use no `jest.mock("expo-router")`). */
export function useFocusEffect(effect: EffectCallback) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const listener = () => setTick((t) => t + 1);
    focusListeners.add(listener);
    return () => void focusListeners.delete(listener);
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(effect, [tick]);
}

/** A tela já montada volta ao foco: os efeitos de `useFocusEffect` rodam de novo. */
export async function focusScreen() {
  await act(async () => {
    focusListeners.forEach((listener) => listener());
  });
}
