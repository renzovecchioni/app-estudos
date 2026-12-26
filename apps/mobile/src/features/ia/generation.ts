import { aiCodeText } from "@/api/ai";
import type { GenerationIn, GenerationKind, GenerationStatus } from "@/api/types";
import { formatInt } from "@/lib/format";

import { textLength } from "./tutor";

// --- limites do servidor (`ai/schemas.py`, `ai/generation_schemas.py`) -------------------------

export const FREE_TEXT_MAX = 6000;
/** Materiais de apoio por pedido (`MAX_MATERIALS` do contexto). */
export const MAX_SOURCE_MATERIALS = 3;
export const DEFAULT_COUNT = 10;

export type KindInfo = { kind: GenerationKind; title: string; description: string };

/** Os sete tipos, na ordem em que aparecem. */
export const KINDS: KindInfo[] = [
  { kind: "summary", title: "Resumo", description: "Os pontos principais do material em poucas seções." },
  { kind: "flashcards", title: "Flashcards", description: "Cartões de frente e verso para revisar." },
  { kind: "mindmap", title: "Mapa mental", description: "Os conceitos em uma árvore que abre e fecha." },
  { kind: "exercises", title: "Exercícios", description: "Questões de múltipla escolha com explicação." },
  { kind: "simulado", title: "Simulado", description: "Uma prova curta para treinar sem consulta." },
  { kind: "guide", title: "Guia de estudo", description: "Um passo a passo para estudar o assunto." },
  { kind: "exam_review", title: "Revisão para prova", description: "Resumo e lista de conferência para a véspera." },
];

export const kindTitle = (kind: string): string => KINDS.find((k) => k.kind === kind)?.title ?? "Material";

/** Teto de itens por tipo (só estes têm quantidade). */
const COUNT_MAX: Partial<Record<GenerationKind, number>> = { flashcards: 40, exercises: 20, simulado: 30 };
const COUNT_CHOICES: Partial<Record<GenerationKind, number[]>> = {
  flashcards: [5, 10, 20, 30, 40],
  exercises: [5, 10, 15, 20],
  simulado: [5, 10, 20, 30],
};

export const hasCount = (kind: GenerationKind | null): boolean => kind !== null && kind in COUNT_MAX;
export const countChoices = (kind: GenerationKind | null): number[] => (kind ? (COUNT_CHOICES[kind] ?? []) : []);
/** Mantém a quantidade escolhida se o novo tipo a aceita; senão volta ao padrão. */
export const clampCount = (kind: GenerationKind, count: number): number => {
  const max = COUNT_MAX[kind];
  return max !== undefined && count > max ? DEFAULT_COUNT : count;
};

// --- o pedido ----------------------------------------------------------------------------------

export type SourceType = "material" | "text" | "topic" | "recording";

export type CreateForm = {
  kind: GenerationKind | null;
  subjectId: string | null;
  /** Exatamente uma fonte vale: a que está escolhida. As outras ficam guardadas só até trocar. */
  source: SourceType | null;
  materialIds: string[];
  text: string;
  topicId: string | null;
  /** A aula gravada que serve de fonte; só vem preenchida quando a tela abre a partir de uma gravação. */
  recordingId: string | null;
  count: number;
};

export const EMPTY_FORM: CreateForm = {
  kind: null,
  subjectId: null,
  source: null,
  materialIds: [],
  text: "",
  topicId: null,
  recordingId: null,
  count: DEFAULT_COUNT,
};

export const textChars = (text: string) => textLength(text.trim());

/** O pedido pronto para a API, ou o motivo (em português) de ainda não dar para criar. */
export function buildRequest(form: CreateForm): { request: GenerationIn } | { issue: string } {
  if (form.kind === null) return { issue: "Escolha o tipo de material." };
  if (form.subjectId === null) return { issue: "Escolha a matéria." };
  const base: GenerationIn = { kind: form.kind, subject_id: form.subjectId };
  if (form.source === "material" && form.materialIds.length > 0) {
    base.material_ids = form.materialIds.slice(0, MAX_SOURCE_MATERIALS);
  } else if (form.source === "text" && form.text.trim() !== "") {
    if (textChars(form.text) > FREE_TEXT_MAX) {
      return { issue: `O texto passa do limite de ${formatInt(FREE_TEXT_MAX)} caracteres. Corte um trecho.` };
    }
    base.free_text = form.text.trim();
  } else if (form.source === "topic" && form.topicId !== null) {
    base.topic_id = form.topicId;
  } else if (form.source === "recording" && form.recordingId !== null) {
    base.recording_id = form.recordingId;
  } else {
    return { issue: "Escolha uma fonte: um material da matéria, um texto colado ou um assunto." };
  }
  if (hasCount(form.kind)) base.count = form.count;
  return { request: base };
}

// --- estado e falha ----------------------------------------------------------------------------

export const STATUS_LABEL: Record<GenerationStatus, string> = {
  queued: "Na fila",
  running: "Gerando",
  ready: "Pronto",
  failed: "Falhou",
  saved: "Salvo",
  cancelled: "Cancelado",
};
export const statusLabel = (status: string): string => STATUS_LABEL[status as GenerationStatus] ?? "Em andamento";

const ITEM_KINDS: ReadonlySet<string> = new Set(["flashcards", "exercises", "simulado"]);

/**
 * Motivo da falha para o aluno. O limite de saída do modelo é menor que o teto de itens do servidor,
 * então um pedido grande pode terminar em `output_too_long`: o texto diz o que reduzir.
 */
export function failureText(code: string | null | undefined, kind: string): string {
  if (code === "output_too_long") {
    return ITEM_KINDS.has(kind)
      ? "A IA não conseguiu devolver tantos itens de uma vez. Peça menos itens ou use uma fonte mais curta e tente de novo."
      : "A IA não conseguiu devolver o material inteiro de uma vez. Use uma fonte mais curta e tente de novo.";
  }
  return aiCodeText(code);
}

// --- leitura defensiva do resultado ------------------------------------------------------------
// O servidor valida o formato, mas o app lê tudo como desconhecido: um campo novo, ausente ou de tipo
// errado nunca derruba a tela. O que não dá para mostrar vira `null` e a tela avisa.

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

export type DocumentView = {
  title: string;
  sections: { heading: string; text: string }[];
  /** Só na revisão para prova. */
  checklist: string[];
};

export function readDocument(result: unknown): DocumentView | null {
  const r = rec(result);
  if (!r) return null;
  const sections = list(r.sections)
    .map(rec)
    .filter((s): s is Rec => s !== null)
    .map((s) => ({ heading: str(s.heading), text: str(s.text) }))
    .filter((s) => s.heading !== "" || s.text !== "");
  const checklist = list(r.checklist).map(str).filter((x) => x !== "");
  const title = str(r.title);
  return title === "" && sections.length === 0 ? null : { title, sections, checklist };
}

export type CardView = { front: string; back: string };

export function readCards(result: unknown): CardView[] | null {
  const cards = list(rec(result)?.cards)
    .map(rec)
    .filter((c): c is Rec => c !== null)
    .map((c) => ({ front: str(c.front), back: str(c.back) }))
    .filter((c) => c.front !== "" || c.back !== "");
  return cards.length > 0 ? cards : null;
}

export type MindmapNodeView = { label: string; children: MindmapNodeView[] };
/** O servidor limita a 4 níveis e 60 nós; o app aceita um pouco mais, mas nunca recursão sem fim. */
const MAX_READ_DEPTH = 8;

function readNode(value: unknown, depth: number): MindmapNodeView | null {
  const r = rec(value);
  const label = str(r?.label);
  if (!r || label === "") return null;
  const children =
    depth >= MAX_READ_DEPTH
      ? []
      : list(r.children)
          .map((c) => readNode(c, depth + 1))
          .filter((c): c is MindmapNodeView => c !== null);
  return { label, children };
}

export const readMindmap = (result: unknown): MindmapNodeView | null => readNode(rec(result)?.root, 0);

export type ExerciseView = {
  statement: string;
  choices: string[];
  /** Posição da alternativa certa, ou `null` se o servidor mandou algo que não aponta para uma. */
  answerIndex: number | null;
  explanation: string;
};

export function readItems(result: unknown): ExerciseView[] | null {
  const items = list(rec(result)?.items)
    .map(rec)
    .filter((i): i is Rec => i !== null && str(i.statement) !== "")
    .map((i) => {
      const choices = list(i.choices).filter((c): c is string => typeof c === "string");
      const at = i.answer_index;
      const answerIndex = typeof at === "number" && Number.isInteger(at) && at >= 0 && at < choices.length ? at : null;
      return { statement: str(i.statement), choices, answerIndex, explanation: str(i.explanation) };
    });
  return items.length > 0 ? items : null;
}

/** A letra da alternativa ("A", "B"...). */
export const choiceLetter = (index: number) => String.fromCharCode(65 + index);

/** Dá para mostrar este resultado? Se não, a tela não oferece editar. */
export function isReadable(kind: GenerationKind, result: unknown): boolean {
  switch (kind) {
    case "flashcards":
      return readCards(result) !== null;
    case "mindmap":
      return readMindmap(result) !== null;
    case "exercises":
    case "simulado":
      return readItems(result) !== null;
    default:
      return readDocument(result) !== null;
  }
}

// --- edição ------------------------------------------------------------------------------------
// O `PATCH` troca o resultado inteiro e o servidor aplica o mesmo esquema da resposta do modelo:
// estes são os tetos de lá, conferidos antes de enviar para o aluno ver o problema ao lado do campo.

export const LIMITS = {
  title: 200,
  heading: 200,
  paragraph: 8000,
  checklist: 500,
  front: 500,
  back: 2000,
  label: 120,
  statement: 3000,
  choice: 500,
  explanation: 3000,
} as const;

export type Draft =
  | { kind: "document"; value: DocumentView }
  | { kind: "cards"; value: CardView[] }
  | { kind: "mindmap"; value: MindmapNodeView }
  | { kind: "items"; value: ExerciseView[] };

export function toDraft(kind: GenerationKind, result: unknown): Draft | null {
  switch (kind) {
    case "flashcards": {
      const value = readCards(result);
      return value && { kind: "cards", value };
    }
    case "mindmap": {
      const value = readMindmap(result);
      return value && { kind: "mindmap", value };
    }
    case "exercises":
    case "simulado": {
      const value = readItems(result);
      return value && { kind: "items", value };
    }
    default: {
      const value = readDocument(result);
      return value && { kind: "document", value };
    }
  }
}

/** O corpo do `PATCH` (`result`), no formato do tipo. */
export function fromDraft(kind: GenerationKind, draft: Draft): Record<string, unknown> {
  switch (draft.kind) {
    case "cards":
      return { cards: draft.value };
    case "mindmap":
      return { root: draft.value };
    case "items":
      return {
        items: draft.value.map((i) => ({
          statement: i.statement,
          choices: i.choices,
          answer_index: i.answerIndex ?? 0,
          explanation: i.explanation,
        })),
      };
    case "document": {
      const { title, sections, checklist } = draft.value;
      return kind === "exam_review" ? { title, sections, checklist } : { title, sections };
    }
  }
}

const blank = (v: string) => v.trim() === "";
const tooLong = (v: string, max: number) => textLength(v.trim()) > max;

/** O primeiro problema do rascunho (texto vazio ou grande demais), ou `null` se pode enviar. */
export function draftIssue(draft: Draft): string | null {
  const check = (name: string, value: string, max: number): string | null =>
    blank(value) ? `${name} não pode ficar em branco.` : tooLong(value, max) ? `${name} passa de ${formatInt(max)} caracteres.` : null;
  switch (draft.kind) {
    case "document": {
      const d = draft.value;
      return (
        check("O título", d.title, LIMITS.title) ??
        d.sections.map((s, i) => check(`O título da seção ${i + 1}`, s.heading, LIMITS.heading) ?? check(`O texto da seção ${i + 1}`, s.text, LIMITS.paragraph)).find(Boolean) ??
        d.checklist.map((c, i) => check(`O item ${i + 1} da lista de conferência`, c, LIMITS.checklist)).find(Boolean) ??
        null
      );
    }
    case "cards":
      return (
        draft.value
          .map((c, i) => check(`A frente do cartão ${i + 1}`, c.front, LIMITS.front) ?? check(`O verso do cartão ${i + 1}`, c.back, LIMITS.back))
          .find(Boolean) ?? null
      );
    case "mindmap": {
      const walk = (node: MindmapNodeView): string | null =>
        check(`O nó "${node.label.slice(0, 30)}"`, node.label, LIMITS.label) ?? node.children.map(walk).find(Boolean) ?? null;
      return walk(draft.value);
    }
    case "items":
      return (
        draft.value
          .map((q, i) => {
            const repeated = new Set(q.choices.map((c) => c.trim())).size !== q.choices.length;
            return (
              check(`O enunciado da questão ${i + 1}`, q.statement, LIMITS.statement) ??
              q.choices.map((c, j) => check(`A alternativa ${choiceLetter(j)} da questão ${i + 1}`, c, LIMITS.choice)).find(Boolean) ??
              (repeated ? `A questão ${i + 1} tem alternativas repetidas.` : null) ??
              check(`A explicação da questão ${i + 1}`, q.explanation, LIMITS.explanation)
            );
          })
          .find(Boolean) ?? null
      );
  }
}
