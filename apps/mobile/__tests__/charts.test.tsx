import { fireEvent, screen } from "@testing-library/react-native";

import { BarChart } from "@/ui/BarChart";
import { BarList } from "@/ui/BarList";
import { DonutChart } from "@/ui/DonutChart";
import { SegmentedControl } from "@/ui/SegmentedControl";

import { renderScreen } from "./helpers/render";

const fmt = (v: number) => `${v} min`;

describe.each(["light", "dark"] as const)("tema %s", (scheme) => {
  test("SegmentedControl chama onChange e marca só a opção atual", async () => {
    const onChange = jest.fn();
    await renderScreen(
      <SegmentedControl
        options={[
          { value: "week", label: "Semana" },
          { value: "month", label: "Mês" },
        ]}
        value="week"
        onChange={onChange}
      />,
      { scheme },
    );
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    expect(tabs[0].props.accessibilityState).toEqual({ selected: true });
    expect(tabs[1].props.accessibilityState).toEqual({ selected: false });
    await fireEvent.press(screen.getByText("Mês"));
    expect(onChange).toHaveBeenCalledWith("month");
  });

  test("BarChart mostra rótulos e resumo acessível", async () => {
    await renderScreen(
      <BarChart
        points={[
          { label: "Seg", value: 20 },
          { label: "Ter", value: 0 },
        ]}
        format={fmt}
        emptyMessage="Sem estudo"
      />,
      { scheme },
    );
    expect(screen.getByText("Seg")).toBeTruthy();
    expect(screen.getByText("Ter")).toBeTruthy();
    expect(screen.getByLabelText("Seg 20 min, Ter 0 min")).toBeTruthy();
    expect(screen.queryByText("Sem estudo")).toBeNull();
  });

  test("BarChart com tudo zero mostra só a mensagem vazia", async () => {
    await renderScreen(
      <BarChart points={[{ label: "Seg", value: 0 }]} format={fmt} emptyMessage="Sem estudo" />,
      { scheme },
    );
    expect(screen.getByText("Sem estudo")).toBeTruthy();
    expect(screen.queryByText("Seg")).toBeNull();
    expect(screen.queryByTestId("bar")).toBeNull();
  });

  test("DonutChart 3 certas e 1 errada mostra 75% e a legenda", async () => {
    await renderScreen(<DonutChart correct={3} incorrect={1} emptyMessage="Sem respostas" />, {
      scheme,
    });
    expect(screen.getByText("75%")).toBeTruthy();
    expect(screen.getByText("Certas 3 · Erradas 1")).toBeTruthy();
  });

  test("DonutChart sem respostas mostra a mensagem vazia", async () => {
    await renderScreen(<DonutChart correct={0} incorrect={0} emptyMessage="Sem respostas" />, {
      scheme,
    });
    expect(screen.getByText("Sem respostas")).toBeTruthy();
    expect(screen.queryByText("0%")).toBeNull();
  });

  test("BarList mostra 'sem dados' para valor nulo", async () => {
    await renderScreen(
      <BarList
        items={[
          { label: "Condicional", value: 0.5, detail: "1 de 2" },
          { label: "Independentes", value: null },
        ]}
        emptyMessage="Sem assuntos"
      />,
      { scheme },
    );
    expect(screen.getByText("Condicional")).toBeTruthy();
    expect(screen.getByText("1 de 2")).toBeTruthy();
    expect(screen.getByText("sem dados")).toBeTruthy();
  });

  test("BarList sem itens mostra a mensagem vazia", async () => {
    await renderScreen(<BarList items={[]} emptyMessage="Sem assuntos" />, { scheme });
    expect(screen.getByText("Sem assuntos")).toBeTruthy();
  });
});
