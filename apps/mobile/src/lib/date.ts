/** "25/12/2026" -> "2026-12-25". Vazio -> null. Qualquer outra coisa -> "invalid". */
export function parseBrDate(input: string): string | null | "invalid" {
  const text = input.trim();
  if (text === "") return null;
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  if (!m) return "invalid";
  const [day, month, year] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const d = new Date(Date.UTC(year, month - 1, day));
  const ok = d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
  return ok ? `${m[3]}-${m[2]}-${m[1]}` : "invalid";
}
