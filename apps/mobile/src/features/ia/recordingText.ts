import { aiErrorMessage } from "@/api/ai";
import { ApiError } from "@/api/client";
import type { RecordingOut, RecordingStatus } from "@/api/types";
import { formatDateTimeIn } from "@/lib/date";

import { formatElapsed } from "./recording";

export const RECORDING_STATUS_LABEL: Record<RecordingStatus, string> = {
  created: "Áudio não enviado",
  queued: "Na fila",
  transcribing: "Transcrevendo",
  summarizing: "Resumindo",
  ready: "Pronta para conferir",
  failed: "Falhou",
};

/** Quanto tempo o servidor guarda a gravação, e até quando. O prazo só existe depois do envio do áudio. */
export function retentionText(r: Pick<RecordingOut, "retention_days" | "delete_after">, timezone?: string): string {
  const kept = `Guardada por ${r.retention_days} dias`;
  return r.delete_after
    ? `${kept} · será apagada em ${formatDateTimeIn(r.delete_after, timezone)}`
    : `${kept} · o prazo conta a partir do envio do áudio`;
}

export const durationText = (ms: number | null): string | null => (ms === null ? null : formatElapsed(ms));

/** O trecho `idx` (que o servidor numera de 0) como o aluno o lê: "Trecho 1" é o primeiro. */
export const segmentLabel = (idx: number): string => `Trecho ${idx + 1}`;

/**
 * Falha ao salvar na matéria. O 409 é quase sempre "já salva": a rota só aceita uma vez por matéria (e a
 * tela só a oferece com a gravação pronta). O texto cru do servidor nunca é mostrado.
 */
export function saveErrorText(error: unknown, timezone?: string): string {
  if (error instanceof ApiError && !error.network) {
    if (error.status === 409)
      return /já foi salva/.test(error.message)
        ? "Esta gravação já foi salva nesta matéria. Escolha outra matéria ou procure o material na biblioteca."
        : "A gravação ainda não está pronta para salvar.";
    if (error.status === 422) return "As partes escolhidas estão vazias. Escolha outra parte.";
  }
  return aiErrorMessage(error, { timezone }).text;
}
