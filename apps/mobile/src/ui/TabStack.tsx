import { Stack } from "expo-router";

/** Pilha sem cabeçalho nativo: cada aba tem a sua, para telas internas manterem a barra de abas. */
export function TabStack() {
  return <Stack screenOptions={{ headerShown: false }} />;
}
