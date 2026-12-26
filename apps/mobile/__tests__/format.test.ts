import { formatDateTimeIn } from "@/lib/date";
import { formatDuration, formatInt } from "@/lib/format";

test.each([
  [0, "0 min"],
  [59, "0 min"],
  [60, "1 min"],
  [3599, "59 min"],
  [3600, "1 h 00 min"],
  [3720, "1 h 02 min"],
  [36000 + 59 * 60, "10 h 59 min"],
])("formatDuration(%d) = %s", (seconds, expected) => {
  expect(formatDuration(seconds)).toBe(expected);
});

test.each([
  [0, "0"],
  [999, "999"],
  [1000, "1.000"],
  [1500000, "1.500.000"],
])("formatInt(%i) separa os milhares com ponto", (n, text) => {
  expect(formatInt(n)).toBe(text);
});

test("formatDateTimeIn escreve a data e a hora no fuso pedido, e ignora fuso inválido", () => {
  expect(formatDateTimeIn("2026-12-26T03:00:00Z", "America/Sao_Paulo")).toBe("26/12/2026 às 00:00");
  expect(formatDateTimeIn("2026-12-26T03:00:00Z", "Asia/Tokyo")).toBe("26/12/2026 às 12:00");
  expect(formatDateTimeIn("2026-12-26T03:00:00Z", "Nao/Existe")).toMatch(/^\d{2}\/\d{2}\/2026 às \d{2}:\d{2}$/);
});
