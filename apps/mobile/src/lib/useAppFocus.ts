import { focusManager } from "@tanstack/react-query";
import { useEffect } from "react";
import { AppState, Platform } from "react-native";

/**
 * No celular o TanStack Query não sabe que o app saiu da tela: sem este aviso, as releituras periódicas
 * seguem em segundo plano. Ao voltar, o que estiver velho é relido. Na web vale o padrão (visibilidade da aba).
 */
export function useAppFocus(): void {
  useEffect(() => {
    if (Platform.OS === "web") return;
    const sub = AppState.addEventListener("change", (state) => focusManager.setFocused(state === "active"));
    return () => sub.remove();
  }, []);
}
