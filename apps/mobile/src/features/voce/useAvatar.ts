import { useState } from "react";

import { ApiError } from "@/api/client";
import { useDeleteFile, useUploadFile } from "@/api/materials";
import { useSetAvatar } from "@/api/productivity";
import { socialErrorMessage } from "@/api/social";
import type { Me } from "@/api/types";
import { pickImage, toFormData } from "@/lib/upload";

/** O texto do servidor em 403 vale (é a regra de idade); o resto é do app, em português. */
export function avatarErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return "Não foi possível salvar a foto. Tente de novo.";
  if (error.network) return "Sem conexão com a internet. Verifique e tente de novo.";
  switch (error.status) {
    case 403:
      return socialErrorMessage(error);
    case 413:
      return "Imagem maior que 10 MB.";
    case 415:
    case 422:
      return "Imagem inválida. Use PNG, JPEG ou WebP.";
    case 429:
      return "Muitos envios ou arquivos ainda sem uso. Aguarde um pouco e tente de novo.";
    default:
      return "Não foi possível salvar a foto. Tente de novo.";
  }
}

/**
 * Foto de perfil: escolhe a imagem, envia (`POST /files`) e só então a define (`PUT /me/avatar`).
 * O servidor guarda no máximo 20 arquivos enviados e sem uso por pessoa, então nada fica órfão:
 * se definir a foto falha, o arquivo novo é apagado; se dá certo, o da foto anterior é apagado.
 * Apagar é sempre best-effort: a falha do DELETE nunca aparece nem trava a tela.
 */
export function useAvatar(me: Me) {
  const upload = useUploadFile();
  const setAvatar = useSetAvatar();
  const deleteFile = useDeleteFile();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const discard = (fileId: string) => deleteFile.mutate(fileId, { onError: () => {} });

  async function change() {
    if (busy) return;
    setError(null);
    let picked;
    try {
      picked = await pickImage();
    } catch {
      return setError("Não foi possível abrir a galeria de imagens.");
    }
    if (!picked) return;
    const previous = me.avatar_file_id;
    setBusy(true);
    try {
      const sent = await upload.mutateAsync(toFormData(picked));
      try {
        await setAvatar.mutateAsync(sent.id);
      } catch (e) {
        discard(sent.id);
        throw e;
      }
      if (previous && previous !== sent.id) discard(previous);
    } catch (e) {
      setError(avatarErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    const previous = me.avatar_file_id;
    if (busy || !previous) return;
    setError(null);
    setBusy(true);
    try {
      await setAvatar.mutateAsync(null);
      discard(previous);
    } catch (e) {
      setError(avatarErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return { busy, error, change, remove };
}
