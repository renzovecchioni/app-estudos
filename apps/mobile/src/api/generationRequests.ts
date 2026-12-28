import type { GenerationIn } from "@/api/types";

/**
 * O pedido de cada geração criada neste aparelho, só em memória. A API não devolve o que o aluno
 * escolheu (texto colado e materiais saem do rascunho), então "Tentar de novo" depois de uma falha
 * reenvia o mesmo pedido a partir daqui, sem o aluno refazer nada. Perdido ao fechar o app: sem ele a
 * tela leva de volta ao formulário em vez de fingir que sabe o pedido. Guarda as últimas 20.
 */
const MAX_KEPT = 20;
const requests = new Map<string, GenerationIn>();

export function rememberRequest(generationId: string, request: GenerationIn): void {
  requests.delete(generationId);
  requests.set(generationId, request);
  while (requests.size > MAX_KEPT) requests.delete(requests.keys().next().value as string);
}

export const recallRequest = (generationId: string): GenerationIn | undefined => requests.get(generationId);

export const forgetRequest = (generationId: string): void => void requests.delete(generationId);

/** Saída da conta: o texto colado e os materiais escolhidos são dela. */
export const clearRequests = (): void => requests.clear();
