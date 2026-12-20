import type { Today } from "@/api/types";

export type QueueItem = {
  questionId: string;
  topicName: string;
  kind: "review" | "new" | "correction";
};

/** Fila da sessão do dia: revisão, depois novas, depois correção; sem repetir questões. */
export function buildQueue(today: Today): QueueItem[] {
  const items: QueueItem[] = [];
  const seen = new Set<string>();
  const add = (questionId: string | null, topicName: string, kind: QueueItem["kind"]) => {
    if (questionId === null || seen.has(questionId)) return;
    seen.add(questionId);
    items.push({ questionId, topicName, kind });
  };
  for (const r of today.review) add(r.question_id, r.topic_name, "review");
  for (const n of today.new) add(n.question_id, "Questão nova", "new");
  for (const c of today.correction) add(c.question_id, c.topic_name, "correction");
  return items;
}
