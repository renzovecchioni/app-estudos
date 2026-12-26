import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useCallback } from "react";

import { aiKeys } from "@/api/ai";

import { hubHref } from "./routes";
import { stashAsk, type TutorAsk } from "./tutorAsk";

/**
 * O servidor recusou por falta de consentimento (`consent_required`): o hub tem o cartão do aceite.
 * Relê o consentimento e volta ao hub, que é a base da pilha da aba (nunca empilha outro).
 * Com um pedido de outra aba (`ask`: a questão escolhida), ele espera o aceite e o hub segue para o Tutor.
 */
export function useConsentGate() {
  const router = useRouter();
  const queryClient = useQueryClient();
  return useCallback(
    (ask?: TutorAsk | null) => {
      if (ask) stashAsk(ask);
      void queryClient.invalidateQueries({ queryKey: aiKeys.consent });
      router.dismissTo(hubHref());
    },
    [router, queryClient],
  );
}
