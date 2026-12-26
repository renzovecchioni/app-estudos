import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useCallback } from "react";

import { aiKeys } from "@/api/ai";

import { hubHref } from "./routes";

/**
 * O servidor recusou por falta de consentimento (`consent_required`): o hub tem o cartão do aceite.
 * Relê o consentimento e volta ao hub, que é a base da pilha da aba (nunca empilha outro).
 */
export function useConsentGate() {
  const router = useRouter();
  const queryClient = useQueryClient();
  return useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: aiKeys.consent });
    router.dismissTo(hubHref());
  }, [router, queryClient]);
}
