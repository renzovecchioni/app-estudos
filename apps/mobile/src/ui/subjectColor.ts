import { tokens } from "./tokens";

const PASTELS = Object.values(tokens.colors.pastel);

/** Cor estável de uma disciplina: o mesmo nome sempre cai no mesmo pastel. */
export function subjectColor(name: string): { bg: string } {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  return { bg: PASTELS[hash % PASTELS.length] };
}
