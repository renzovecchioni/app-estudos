import { screen } from "@testing-library/react-native";

import ComunidadesScreen from "@/app/(tabs)/comunidades/index";
import IaScreen from "@/app/(tabs)/ia/index";
import RedeScreen from "@/app/(tabs)/rede/index";

import { renderScreen } from "./helpers/render";

describe.each([
  ["Rede", RedeScreen, "Aqui vai ficar o feed de estudos, com publicações de colegas e comunidades."],
  ["Comunidades", ComunidadesScreen, "Aqui vão ficar suas comunidades e canais de conversa."],
  ["IA", IaScreen, "Aqui vão ficar o tutor, a criação de materiais e a gravação de aulas."],
] as const)("aba %s em construção", (title, Screen, message) => {
  test("mostra o título, avisa que está em construção e não oferece ações falsas", async () => {
    await renderScreen(<Screen />);
    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.getByText("Em construção")).toBeTruthy();
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});
