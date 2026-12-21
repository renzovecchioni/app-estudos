import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";

import { useSession } from "@/api/session";
import { useTheme } from "@/ui/theme";

/**
 * Pilha raiz: telas de quem está logado ficam atrás de um guard; as de login, só para quem saiu.
 * A raiz (`index`) fica no guard de quem está logado: sem sessão, o router cai sozinho no login.
 * Um `Redirect` em rota sem guard não navega quando a sessão muda (tela em branco).
 */
export function RootRoutes() {
  const { status } = useSession();
  const { colors, scheme } = useTheme();
  if (status === "loading") return null;
  return (
    <>
      <StatusBar style={scheme === "dark" ? "light" : "dark"} />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }}>
        <Stack.Protected guard={status === "in"}>
          <Stack.Screen name="index" />
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="onboarding" />
          <Stack.Screen name="sessao" />
        </Stack.Protected>
        <Stack.Protected guard={status === "out"}>
          <Stack.Screen name="(auth)" />
        </Stack.Protected>
      </Stack>
    </>
  );
}
