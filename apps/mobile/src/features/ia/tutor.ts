import type { TutorMessageOut, TutorMode } from "@/api/types";

/** Limite do servidor (`MESSAGE_MAX`), contado por caractere como lá. */
export const TUTOR_TEXT_MAX = 4000;
export const MAX_HINT_LEVEL = 3;

export const TUTOR_DISCLAIMER =
  "A IA pode errar. Compare a resposta com o gabarito oficial e com o seu material antes de confiar nela.";

/** Modos que têm botão. `free` é o envio comum. */
export type ChipMode = Exclude<TutorMode, "free">;

/** `text` é o que vai quando o campo está vazio: o chip pede sobre a conversa que já existe. */
export const MODE_CHIPS: { mode: ChipMode; label: string; text: string }[] = [
  { mode: "explain", label: "Explicar", text: "Explique." },
  { mode: "steps", label: "Passo a passo", text: "Mostre o passo a passo." },
  { mode: "hint", label: "Dica", text: "Me dê uma dica." },
  { mode: "similar", label: "Questão parecida", text: "Me dê uma questão parecida." },
  { mode: "topic", label: "Explicar o assunto", text: "Explique o assunto." },
  // Em geral com a foto da resolução anexada.
  { mode: "check", label: "Conferir resolução", text: "Confira a minha resolução." },
];

/** Tamanho como o servidor conta (um emoji vale um). */
export const textLength = (text: string) => [...text].length;

/**
 * Nível da PRÓXIMA dica: 1 numa sequência nova, +1 a cada dica já entregue, no máximo 3. A sequência é
 * a das últimas perguntas do aluno em modo `hint`; qualquer outro modo a interrompe. Vem do que está
 * gravado na conversa, então uma dica que falhou não sobe o nível e reabrir a conversa não o zera.
 */
export function nextHintLevel(messages: TutorMessageOut[]): 1 | 2 | 3 {
  let last = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "user") continue;
    last = m.mode === "hint" ? (m.hint_level ?? 1) : 0;
    break;
  }
  return Math.min(MAX_HINT_LEVEL, last + 1) as 1 | 2 | 3;
}
