export const MAX_INTERESTS = 5;
export const MAX_INTEREST_LENGTH = 30;

export type AddInterest = { list: string[]; error?: undefined } | { list?: undefined; error: string };

/** Mesmas regras do servidor: até 5, de 1 a 30 caracteres, sem repetir (a caixa não conta). */
export function addInterest(current: string[], text: string): AddInterest {
  const interest = text.trim();
  if (current.length >= MAX_INTERESTS) return { error: `Máximo de ${MAX_INTERESTS} interesses.` };
  if (interest.length > MAX_INTEREST_LENGTH) {
    return { error: `Cada interesse tem até ${MAX_INTEREST_LENGTH} caracteres.` };
  }
  if (current.some((item) => item.toLowerCase() === interest.toLowerCase())) {
    return { error: "Esse interesse já está na lista." };
  }
  return { list: [...current, interest] };
}
