import type { AttachmentItem } from "@/features/rede/composer";

/**
 * Rascunho do campo do Tutor que sobrevive a uma saída forçada da tela (hoje: o aceite dos termos
 * foi revogado e o app leva ao hub). Só em memória, uma vez por conversa: voltar à conversa devolve o
 * texto e os anexos (já enviados ao servidor, ainda sem uso) ao campo, e ler o rascunho já o tira
 * daqui. Nada vai a disco nem a log.
 */
const drafts = new Map<string, string>();
const draftFiles = new Map<string, AttachmentItem[]>();

export function saveDraft(conversationId: string, text: string, attachments: AttachmentItem[] = []): void {
  if (text.trim()) drafts.set(conversationId, text);
  const sent = attachments.filter((a) => a.status === "done");
  if (sent.length) draftFiles.set(conversationId, sent);
}

export function takeDraft(conversationId: string): string | null {
  const text = drafts.get(conversationId) ?? null;
  drafts.delete(conversationId);
  return text;
}

export function takeDraftAttachments(conversationId: string): AttachmentItem[] {
  const items = draftFiles.get(conversationId) ?? [];
  draftFiles.delete(conversationId);
  return items;
}
