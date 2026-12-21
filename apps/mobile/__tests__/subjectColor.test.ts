import { subjectColor } from "@/ui/subjectColor";
import { darkColors, lightColors, pastelPalette } from "@/ui/theme";

const PASTELS = ["#BFD4FF", "#FFE27A", "#B9EBD3", "#FFC7D6", "#D9CCFF", "#FFD9B8"];

test("o mesmo nome sempre devolve a mesma cor", () => {
  expect(subjectColor("Física")).toEqual(subjectColor("Física"));
});

test("a cor sempre é um dos 6 pastéis do design", () => {
  for (const name of ["Física", "Química", "Álgebra", "Língua Portuguesa", "", "x"]) {
    expect(PASTELS).toContain(subjectColor(name).bg);
  }
});

test("o tema traz exatamente os 6 pastéis, iguais no claro e no escuro", () => {
  expect(Object.values(pastelPalette)).toEqual(PASTELS);
  expect(lightColors.pastel).toEqual(darkColors.pastel);
});

test("disciplinas diferentes não caem todas na mesma cor", () => {
  const names = ["Física", "Química", "Biologia", "História", "Geografia", "Álgebra", "Filosofia"];
  expect(new Set(names.map((n) => subjectColor(n).bg)).size).toBeGreaterThan(2);
});
