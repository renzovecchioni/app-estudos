import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react-native";
import type { ReactElement } from "react";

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
