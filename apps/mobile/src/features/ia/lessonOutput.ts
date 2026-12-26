import type { LessonCard, LessonItem, LessonOutput, RecordingOutput, RecordingPart } from "@/api/types";

/** Tetos do servidor (`ai/recording_schemas.py`): o editor avisa antes de o envio ser recusado. */
export const MAX_ITEM_CHARS = 800;
export const MAX_FRONT_CHARS = 500;
export const MAX_BACK_CHARS = 2000;

/** As seções de itens de texto, na ordem em que aparecem (o resumo e os cartões têm forma própria). */
export type ItemSection = "concepts" | "formulas" | "examples" | "important_points" | "review_questions";
export const ITEM_SECTIONS: { key: ItemSection; title: string }[] = [
  { key: "concepts", title: "Conceitos" },
  { key: "formulas", title: "Fórmulas" },
  { key: "examples", title: "Exemplos" },
  { key: "important_points", title: "Pontos importantes" },
  { key: "review_questions", title: "Perguntas de revisão" },
];

/** O nome de cada parte na hora de salvar. */
export const PART_LABEL: Record<RecordingPart, string> = {
  summary: "Resumo",
  concepts: "Conceitos",
  formulas: "Fórmulas",
  examples: "Exemplos",
  important_points: "Pontos importantes",
  review_questions: "Perguntas de revisão",
  flashcards: "Flashcards",
  transcript: "Transcrição",
};
export const AI_PARTS: RecordingPart[] = [
  "summary",
  "concepts",
  "formulas",
  "examples",
  "important_points",
  "review_questions",
  "flashcards",
];

/** A parte tem algo para salvar? O servidor pula seção vazia e recusa (422) se nenhuma sobra. */
export const hasContent = (output: LessonOutput, part: RecordingPart): boolean => {
  if (part === "transcript") return true;
  if (part === "summary") return output.summary.text.trim() !== "";
  return output[part].length > 0;
};

/** Só o que o servidor aceita de volta: sem `truncated` nem `ai_generated`. */
export const toLessonOutput = (o: RecordingOutput): LessonOutput => ({
  summary: o.summary,
  concepts: o.concepts,
  formulas: o.formulas,
  examples: o.examples,
  important_points: o.important_points,
  review_questions: o.review_questions,
  flashcards: o.flashcards,
});

const length = (text: string) => Array.from(text.trim()).length;

/** Por que o resumo editado ainda não pode ser enviado (campo em branco ou grande demais), ou `null`. */
export function outputIssue(o: LessonOutput): string | null {
  const items: { name: string; item: LessonItem }[] = [
    { name: "O resumo", item: o.summary },
    ...ITEM_SECTIONS.flatMap(({ key, title }) => o[key].map((item) => ({ name: title, item }))),
  ];
  for (const { name, item } of items) {
    if (length(item.text) === 0) return `${name}: há um item em branco. Preencha ou remova.`;
    if (length(item.text) > MAX_ITEM_CHARS) return `${name}: um item passa de ${MAX_ITEM_CHARS} caracteres.`;
  }
  for (const card of o.flashcards as LessonCard[]) {
    if (length(card.front) === 0 || length(card.back) === 0) return "Flashcards: há um cartão com a frente ou o verso em branco.";
    if (length(card.front) > MAX_FRONT_CHARS) return `Flashcards: uma frente passa de ${MAX_FRONT_CHARS} caracteres.`;
    if (length(card.back) > MAX_BACK_CHARS) return `Flashcards: um verso passa de ${MAX_BACK_CHARS} caracteres.`;
  }
  return null;
}

/** Quantos itens e cartões a IA marcou para o aluno conferir. */
export const reviewCount = (o: LessonOutput): number =>
  [o.summary, ...ITEM_SECTIONS.flatMap(({ key }) => o[key]), ...o.flashcards].filter((x) => x.needs_review).length;
