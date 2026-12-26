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

/** "2026-12-18T12:00:00Z" -> "18/12/2026" (no fuso do aparelho). */
export function formatBrDate(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

/** "2001-03-09" -> "09/03/2001" (sem Date: nada de fuso). Vazio -> "". */
export function isoToBr(iso: string | null): string {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

/** Dias até uma data, por extenso: "faltam 5 dias", "é hoje", "há 3 dias". */
export function daysLeftText(daysLeft: number): string {
  if (daysLeft === 0) return "é hoje";
  if (daysLeft === 1) return "falta 1 dia";
  if (daysLeft > 1) return `faltam ${daysLeft} dias`;
  return daysLeft === -1 ? "há 1 dia" : `há ${-daysLeft} dias`;
}

/** Há quanto tempo, curto: "agora", "há 5 min", "há 3 h", "há 2 d"; depois de uma semana, a data. */
export function relativeTime(iso: string, now: Date = new Date()): string {
  const seconds = (now.getTime() - new Date(iso).getTime()) / 1000;
  if (seconds < 60) return "agora"; // inclui o relógio do aparelho adiantado (diferença negativa)
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `há ${hours} h`;
  const days = Math.floor(hours / 24);
  return days < 7 ? `há ${days} d` : formatBrDate(iso);
}

/** Hora de uma mensagem, curta e no fuso do aparelho: "10:05" hoje, "24/12 10:05" antes disso. */
export function messageTime(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return time;
  const day = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
  return `${day}${d.getFullYear() === now.getFullYear() ? "" : `/${d.getFullYear()}`} ${time}`;
}

/**
 * "26/12/2026 às 00:00" no fuso `timeZone` (o do perfil: é nele que o dia e o mês de cota viram).
 * Fuso desconhecido (ou sem `Intl` com fusos) cai no fuso do aparelho.
 */
export function formatDateTimeIn(iso: string, timeZone?: string): string {
  const options: Intl.DateTimeFormatOptions = {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  };
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("pt-BR", { ...options, timeZone }).formatToParts(new Date(iso));
  } catch {
    parts = new Intl.DateTimeFormat("pt-BR", options).formatToParts(new Date(iso));
  }
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("day")}/${get("month")}/${get("year")} às ${get("hour")}:${get("minute")}`;
}
