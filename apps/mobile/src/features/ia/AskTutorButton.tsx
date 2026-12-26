import { useRouter } from "expo-router";

import { Button } from "@/ui/Button";

import { askTutorHref } from "./routes";
import type { TutorAsk } from "./tutorAsk";

/**
 * "Perguntar ao Tutor" em telas de OUTRAS abas. A IA é outra aba: `withAnchor` deixa o hub embaixo
 * (o `_layout` da aba IA diz que ele é a base), senão a aba fica presa na tela empilhada e Voltar não
 * chega ao hub. `returnHere` é para tela FORA das abas (`sessao`, na pilha raiz): ali o push monta outra
 * instância das abas por cima, e sem o hub embaixo Voltar a desfaz e retorna à tela, no ponto em que estava.
 * Só abre a lista do Tutor com o pedido; quem decide o que vai ao modelo é a tela dela.
 */
export function AskTutorButton({ ask, onOpen, returnHere = false }: { ask: TutorAsk; onOpen?: () => void; returnHere?: boolean }) {
  const router = useRouter();
  return (
    <Button
      label="Perguntar ao Tutor"
      variant="ghost"
      onPress={() => {
        onOpen?.();
        router.push(askTutorHref(ask), { withAnchor: !returnHere });
      }}
    />
  );
}
