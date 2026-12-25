import { useFocusEffect } from "expo-router";
import { useCallback } from "react";

/**
 * Relê a consulta toda vez que a tela volta ao foco (trocar de aba, voltar de outra tela): sem push, é
 * assim que o que outra pessoa mudou aparece. Na montagem o foco e a consulta se juntam
 * (`cancelRefetch: false`): uma só chamada. O mesmo padrão de `useFollowRequests`.
 */
export function useRefetchOnFocus(refetch: (options: { cancelRefetch: boolean }) => Promise<unknown>) {
  useFocusEffect(
    useCallback(() => {
      void refetch({ cancelRefetch: false });
    }, [refetch]),
  );
}
