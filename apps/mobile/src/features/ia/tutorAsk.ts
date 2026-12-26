import type { QuestionView } from "@/api/types";

/**
 * "Perguntar ao Tutor" vindo de outra aba. Só leva o que a pessoa já vê na tela de origem:
 * - `questionId`: questão do catálogo (a conversa nasce ligada a ela; o servidor monta o contexto);
 * - `subjectId`: matéria já escolhida (a mesma regra do seletor da lista do Tutor);
 * - `text`: enunciado de uma questão de publicação da Rede (não tem id de catálogo), que só vai ao campo
 *   da conversa para a pessoa conferir e enviar. Nada é enviado ao modelo por este caminho.
 */
export type TutorAsk = { questionId?: string; subjectId?: string; text?: string };

type Params = Record<string, string | string[] | undefined>;

const one = (value: string | string[] | undefined) => {
  const first = Array.isArray(value) ? value[0] : value;
  return first && first.trim() ? first : undefined;
};

/** Lê os parâmetros da rota do Tutor; `null` quando não há pedido (a tela abre como sempre). */
export function readAsk(params: Params): TutorAsk | null {
  const ask: TutorAsk = {
    questionId: one(params.question_id),
    subjectId: one(params.subject_id),
    text: one(params.text),
  };
  return ask.questionId || ask.text ? ask : null;
}

/** O que a pessoa leria na publicação: enunciado e alternativas, nunca gabarito nem explicação. */
export function questionDraft(question: QuestionView): string {
  const choices = (question.choices ?? []).map((c, i) => `${String.fromCharCode(65 + i)}) ${c}`);
  return ["Me ajude com esta questão:", question.statement, ...choices].join("\n");
}

// --- consentimento no meio do caminho ----------------------------------------------------------
// Sem o aceite a rota do Tutor responde `consent_required` e o app leva ao hub, onde está o cartão do
// aceite. O pedido espera aqui (memória, uma vaga, 10 min) e o hub segue para o Tutor assim que o aceite
// chega: a pessoa não perde a questão que tinha escolhido.
const PENDING_MS = 10 * 60_000;
let pending: { ask: TutorAsk; at: number } | null = null;

export function stashAsk(ask: TutorAsk): void {
  pending = { ask, at: Date.now() };
}

/** Descarta o pedido: saiu da conta, ou saiu da tela de consentimento sem aceitar. */
export function clearAsk(): void {
  pending = null;
}

/** Lê e consome o pedido que esperava o aceite; vencido ou ausente devolve `null`. */
export function takeAsk(): TutorAsk | null {
  const current = pending;
  pending = null;
  return current && Date.now() - current.at < PENDING_MS ? current.ask : null;
}
