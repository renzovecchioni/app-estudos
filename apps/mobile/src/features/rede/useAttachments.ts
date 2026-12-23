import { useRef, useState } from "react";

import { useUploadFile } from "@/api/materials";
import { toFormData, type PickedFile } from "@/lib/upload";

import { MAX_ATTACHMENTS, attachmentErrorMessage, type AttachmentItem } from "./composer";

/**
 * Anexos da publicação: cada arquivo sobe na hora por `POST /files` e a tela guarda o `file_id`.
 * Remover da lista NÃO apaga o arquivo no servidor: ele fica sem uso e conta no teto de arquivos
 * sem uso do usuário (ver `MAX_UNATTACHED` da API).
 */
export function useAttachments() {
  const upload = useUploadFile();
  const ref = useRef<AttachmentItem[]>([]);
  const counter = useRef(0);
  const [items, setItems] = useState<AttachmentItem[]>([]);
  const [pickError, setPickError] = useState<string | null>(null);

  // A referência é a verdade síncrona (dois toques seguidos veem a mesma lista); o estado só desenha.
  const update = (fn: (list: AttachmentItem[]) => AttachmentItem[]) => {
    ref.current = fn(ref.current);
    setItems(ref.current);
  };
  const patch = (key: string, changes: Partial<AttachmentItem>) =>
    update((list) => list.map((a) => (a.key === key ? { ...a, ...changes } : a)));

  async function send(key: string, picked: PickedFile) {
    try {
      const sent = await upload.mutateAsync(toFormData(picked));
      patch(key, { status: "done", fileId: sent.id, mime: sent.mime, error: undefined });
    } catch (e) {
      patch(key, { status: "failed", error: attachmentErrorMessage(e) });
    }
  }

  /** `pick` é `pickImage` ou `pickPdf`. Com 4 anexos já na lista, não faz nada. */
  async function add(pick: () => Promise<PickedFile | null>) {
    setPickError(null);
    if (ref.current.length >= MAX_ATTACHMENTS) return;
    let picked: PickedFile | null;
    try {
      picked = await pick();
    } catch {
      return setPickError("Não foi possível abrir o seletor de arquivos.");
    }
    if (!picked || ref.current.length >= MAX_ATTACHMENTS) return;
    counter.current += 1;
    const key = `anexo-${counter.current}`;
    update((list) => [
      ...list,
      { key, picked, name: picked.name, mime: picked.mimeType ?? "application/octet-stream", status: "uploading" },
    ]);
    await send(key, picked);
  }

  function retry(key: string) {
    const item = ref.current.find((a) => a.key === key);
    if (!item || item.status !== "failed") return;
    patch(key, { status: "uploading", error: undefined });
    void send(key, item.picked);
  }

  /** Um envio em andamento do item removido termina sem efeito (o `patch` não acha a chave). */
  const remove = (key: string) => update((list) => list.filter((a) => a.key !== key));

  return { items, pickError, add, retry, remove, full: items.length >= MAX_ATTACHMENTS };
}
