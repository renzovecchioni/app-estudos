import { screen } from "@testing-library/react-native";

import IaScreen from "@/app/(tabs)/ia/index";

import { renderScreen } from "./helpers/render";

describe("aba IA em construção", () => {
  test("mostra o título, avisa que está em construção e não oferece ações falsas", async () => {
    await renderScreen(<IaScreen />);
    expect(screen.getByText("IA")).toBeTruthy();
    expect(screen.getByText("Em construção")).toBeTruthy();
    expect(screen.getByText("Aqui vão ficar o tutor, a criação de materiais e a gravação de aulas.")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});
