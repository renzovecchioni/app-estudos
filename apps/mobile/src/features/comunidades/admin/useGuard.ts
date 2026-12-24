import { useRef } from "react";

/**
 * Deixa uma ação por vez em voo. `isPending` da mutação só vira verdadeiro depois de uma
 * re-renderização, e dois toques rápidos passam antes dela; o ref fecha essa brecha. `start`
 * recebe `done`, que deve ser chamado quando a ação termina (com sucesso ou erro).
 */
export function useGuard() {
  const busy = useRef(false);
  return (start: (done: () => void) => void) => {
    if (busy.current) return;
    busy.current = true;
    start(() => {
      busy.current = false;
    });
  };
}
