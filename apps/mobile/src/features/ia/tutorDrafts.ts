/**
 * Rascunho do campo do Tutor que sobrevive a uma saída forçada da tela (hoje: o aceite dos termos
 * foi revogado e o app leva ao hub). Só em memória, uma vez por conversa: voltar à conversa devolve o
 * texto ao campo, e ler o rascunho já o tira daqui. Nada vai a disco nem a log.
 */
const drafts = new Map<string, string>();

export function saveDraft(conversationId: string, text: string): void {
  if (text.trim()) drafts.set(conversationId, text);
}

export function takeDraft(conversationId: string): string | null {
  const text = drafts.get(conversationId) ?? null;
  drafts.delete(conversationId);
  return text;
}
