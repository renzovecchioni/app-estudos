import { useGlobalOverview, useStreak } from "@/api/productivity";
import type { AchievementType } from "@/api/types";

import { MIN_STREAK_DAYS, MIN_WEEK_MINUTES } from "./composer";

export type AchievementProgress = {
  type: AchievementType;
  status: "loading" | "error" | "ready";
  /** Dias de sequência ou segundos de estudo nos últimos 7 dias, como o servidor os lê. */
  value: number;
  /** Por que não dá para publicar (ou `null`): vira o motivo do botão desabilitado. */
  issue: string | null;
  retry: () => void;
};

/**
 * O valor real da conquista, lido dos mesmos endpoints que a sequência e as estatísticas. O servidor
 * calcula de novo ao publicar e é quem decide; aqui só se mostra o número e o mínimo antes do toque.
 */
export function useAchievementProgress(type: AchievementType, enabled: boolean): AchievementProgress {
  const streak = useStreak(enabled && type === "streak");
  const week = useGlobalOverview("week", enabled && type === "week_study");
  const query = type === "streak" ? streak : week;
  const what = type === "streak" ? "sua sequência" : "seu estudo da semana";
  const retry = () => void query.refetch();

  if (!query.data) {
    if (query.isError) {
      return { type, status: "error", value: 0, issue: `Carregue ${what} para publicar.`, retry };
    }
    const waiting = type === "streak" ? "da sua sequência" : "do seu estudo da semana";
    return { type, status: "loading", value: 0, issue: `Aguarde o carregamento ${waiting}.`, retry };
  }
  if (type === "streak") {
    const value = streak.data?.current ?? 0;
    const issue = value < MIN_STREAK_DAYS
      ? `Você precisa de uma sequência de pelo menos ${MIN_STREAK_DAYS} dias para compartilhar.`
      : null;
    return { type, status: "ready", value, issue, retry };
  }
  const seconds = week.data?.studied_seconds_last_7d ?? 0;
  // O servidor compara minutos inteiros (segundos // 60).
  const issue = Math.floor(seconds / 60) < MIN_WEEK_MINUTES
    ? `Você precisa de pelo menos ${MIN_WEEK_MINUTES} minutos de estudo nos últimos 7 dias para compartilhar.`
    : null;
  return { type, status: "ready", value: seconds, issue, retry };
}
