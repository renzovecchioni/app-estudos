import { useRef, useState } from "react";

import { useDeleteFile, useUploadFile } from "@/api/materials";
import { PickError, toFormData, type PickedFile } from "@/lib/upload";

import { MAX_ATTACHMENTS, attachmentErrorMessage, type AttachmentItem } from "./composer";

/** Maior `n` das chaves "anexo-n" da lista (0 se vazia). */
const highestKey = (list: AttachmentItem[]) =>
  list.reduce((max, a) => Math.max(max, Number(/^anexo-(\d+)$/.exec(a.key)?.[1] ?? 0)), 0);

/**
 * Anexos de uma publicação ou mensagem: cada arquivo sobe na hora por `POST /files` e a tela guarda o `file_id`.
 * Remover da lista (ou cancelar o rascunho) também APAGA o arquivo no servidor (`DELETE /files/{id}`),
 * sem travar a tela: se falhar, ele fica sem uso e conta no teto do usuário (`MAX_UNATTACHED` da API).
 */
export function useAttachments(
  origin: "publicação" | "mensagem" = "publicação",
  options: {
    /** Recusa o arquivo ANTES de subir (tamanho, quantidade por tipo): devolve o motivo em texto. */
    validate?: (picked: PickedFile, current: AttachmentItem[]) => string | null;
    /** Arquivos que já estão no servidor e voltam à lista (rascunho guardado ao sair da tela). */
    initial?: AttachmentItem[];
  } = {},
) {
  const upload = useUploadFile();
  const deleteFile = useDeleteFile();
  const ref = useRef<AttachmentItem[]>(options.initial ?? []);
  // O contador parte do maior número já usado: itens restaurados (rascunho) trazem as chaves de outra tela,
  // e uma chave repetida faria `patch` e `remove` mexerem em dois anexos de uma vez.
  const counter = useRef(highestKey(options.initial ?? []));
  const [items, setItems] = useState<AttachmentItem[]>(ref.current);
  const [pickError, setPickError] = useState<string | null>(null);

  // A referência é a verdade síncrona (dois toques seguidos veem a mesma lista); o estado só desenha.
  const update = (fn: (list: AttachmentItem[]) => AttachmentItem[]) => {
    ref.current = fn(ref.current);
    setItems(ref.current);
  };
  const patch = (key: string, changes: Partial<AttachmentItem>) =>
    update((list) => list.map((a) => (a.key === key ? { ...a, ...changes } : a)));

  /** Apaga no servidor sem travar a tela: se falhar, o arquivo só continua sem uso (conta no teto). */
  const discardRemote = (fileId: string) => deleteFile.mutate(fileId, { onError: () => {} });

  async function send(key: string, picked: PickedFile) {
    try {
      const sent = await upload.mutateAsync(toFormData(picked));
      // Removido (ou rascunho cancelado) durante o envio: o arquivo recém-criado não será usado.
      if (!ref.current.some((a) => a.key === key)) return discardRemote(sent.id);
      patch(key, { status: "done", fileId: sent.id, mime: sent.mime, error: undefined });
    } catch (e) {
      patch(key, { status: "failed", error: attachmentErrorMessage(e, origin) });
    }
  }

  /** `pick` é `pickImage` ou `pickPdf`. Com 4 anexos já na lista, não faz nada. */
  async function add(pick: () => Promise<PickedFile | null>) {
    setPickError(null);
    if (ref.current.length >= MAX_ATTACHMENTS) return;
    let picked: PickedFile | null;
    try {
      picked = await pick();
    } catch (e) {
      // `PickError` já traz o texto certo (ex.: sem permissão da câmera).
      return setPickError(e instanceof PickError ? e.message : "Não foi possível abrir o seletor de arquivos.");
    }
    if (!picked || ref.current.length >= MAX_ATTACHMENTS) return;
    const problem = options.validate?.(picked, ref.current) ?? null;
    if (problem) return setPickError(problem);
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

  /** Tira da lista e apaga o arquivo já enviado (best-effort). Envio em andamento: ver `send`. */
  function remove(key: string) {
    const item = ref.current.find((a) => a.key === key);
    update((list) => list.filter((a) => a.key !== key));
    if (item?.status === "done" && item.fileId) discardRemote(item.fileId);
  }

  /**
   * Cancelar o rascunho: apaga todos os arquivos já enviados (NÃO usar quando a publicação falha).
   * Os de `keep` ficam na lista e no servidor.
   */
  function discardAll(keep?: ReadonlySet<string>) {
    const kept = (a: AttachmentItem) => !!a.fileId && !!keep?.has(a.fileId);
    const sent = ref.current.flatMap((a) => (a.status === "done" && a.fileId && !kept(a) ? [a.fileId] : []));
    update((list) => list.filter(kept));
    sent.forEach(discardRemote);
  }

  /** Esvazia a lista SEM apagar os arquivos: a mensagem que os leva é quem cuida deles agora. */
  function release() {
    update(() => []);
  }

  /** Devolve à lista os arquivos de uma mensagem que não foi enviada (pode passar do máximo). */
  function restore(list: AttachmentItem[]) {
    if (list.length) update((current) => [...list, ...current]);
  }

  /** A lista de agora, sem esperar a próxima renderização (quem sai da tela lê aqui, não o último `items`). */
  const getItems = () => ref.current;

  return { items, getItems, pickError, add, retry, remove, discardAll, release, restore, full: items.length >= MAX_ATTACHMENTS };
}
