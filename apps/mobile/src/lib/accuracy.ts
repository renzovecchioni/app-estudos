import type { TopicStat } from "@/api/types";

/** Taxa de acerto por disciplina (acertos / tentativas). Quem não tentou não aparece. */
export function accuracyBySubject(stats: TopicStat[]): Record<string, number> {
  const totals: Record<string, { attempts: number; correct: number }> = {};
  for (const s of stats) {
    const t = (totals[s.subject_id] ??= { attempts: 0, correct: 0 });
    t.attempts += s.attempts;
    t.correct += s.correct;
  }
  const result: Record<string, number> = {};
  for (const [id, t] of Object.entries(totals)) {
    if (t.attempts > 0) result[id] = t.correct / t.attempts;
  }
  return result;
}
