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

// --- anexos de telas que saíram ----------------------------------------------------------------
// Anexos já enviados ao servidor e ainda sem uso não podem se perder quando a tela some sem o botão
// "Voltar" (voltar do sistema, gesto, navegar embora): senão ficam contando no teto de arquivos sem uso
// do servidor (`MAX_UNATTACHED`) até o worker apagá-los (mais de 24 h), e o aluno não tem como liberá-los antes. Ao sair, a
// tela guarda a bandeja aqui (a mesma conversa a recebe de volta ao reabrir) e a próxima tela do Tutor
// que abrir apaga os guardados de OUTRAS conversas. Só memória: se o app for encerrado, o que estava
// guardado se perde sem apagar daqui, e só a varredura do worker o remove.
const mounted = new Set<string>();
/** Telas que estavam abertas na saída da conta: desmontam depois da limpeza e não podem regravar. */
const forgotten = new Set<string>();

export function markMounted(conversationId: string): void {
  forgotten.delete(conversationId);
  mounted.add(conversationId);
}
export function markUnmounted(conversationId: string): void {
  mounted.delete(conversationId);
}

/** Guarda (sem duplicar) os anexos enviados que a tela deixou para trás. */
export function keepDraftFiles(conversationId: string, items: AttachmentItem[]): void {
  const sent = items.filter((a) => a.status === "done" && a.fileId);
  if (!sent.length || forgotten.has(conversationId)) return;
  const have = draftFiles.get(conversationId) ?? [];
  const ids = new Set(have.map((a) => a.fileId));
  draftFiles.set(conversationId, [...have, ...sent.filter((a) => !ids.has(a.fileId))]);
}

/** A conversa voltou à tela com a bandeja viva: o que estava guardado para ela já não vale. */
export function dropDraftFiles(conversationId: string): void {
  draftFiles.delete(conversationId);
}

/** Ids dos arquivos guardados de conversas que NÃO estão abertas (e de `except`): saem do guardado. */
export function takeStaleDraftFileIds(except: string): string[] {
  const ids: string[] = [];
  for (const [conversationId, items] of [...draftFiles]) {
    if (conversationId === except || mounted.has(conversationId)) continue;
    ids.push(...items.flatMap((a) => (a.fileId ? [a.fileId] : [])));
    draftFiles.delete(conversationId);
  }
  return ids;
}

/** Saída da conta: nada do que era dela fica para a próxima (os arquivos sem uso são varridos no servidor). */
export function clearTutorDrafts(): void {
  drafts.clear();
  draftFiles.clear();
  mounted.forEach((id) => forgotten.add(id));
  mounted.clear();
}
