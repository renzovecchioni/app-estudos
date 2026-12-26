/**
 * Passagem da resposta da IA para o compositor da Rede (outra aba). O texto é longo demais para a URL e
 * a rota só leva o id da resposta (`?aiMessageId=`): o texto espera aqui, em memória, e o compositor o
 * lê. Uma vaga só (o último "Compartilhar"). Sem o texto (página recarregada na web) o compositor abre
 * vazio e SEM a marca de IA: o app nunca declara "gerado por IA" sobre um texto que não veio da resposta.
 */
let pending: { messageId: string; text: string } | null = null;

export function stashShare(messageId: string, text: string): void {
  pending = { messageId, text };
}

/** Lê sem consumir (o React pode montar o compositor mais de uma vez); `clearShare` limpa ao terminar. */
export function peekShare(messageId: string): { messageId: string; text: string } | null {
  return pending && pending.messageId === messageId ? pending : null;
}

export function clearShare(): void {
  pending = null;
}
