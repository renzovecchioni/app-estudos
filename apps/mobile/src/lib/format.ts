/** Duração curta para tela: `45 min`, `1 h 02 min`. Menos de 1 minuto conta como `0 min`. */
export function formatDuration(seconds: number): string {
  const minutes = Math.floor(Math.max(0, seconds) / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${String(minutes % 60).padStart(2, "0")} min`;
}

/** "1 seguidor", "2 seguidores": o número vem na frente do texto. */
export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Inteiro com ponto de milhar ("1.500.000"), sem depender de `Intl` no aparelho. */
export const formatInt = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
