import { fireEvent, screen } from "@testing-library/react-native";

import { CalendarGrid } from "@/ui/CalendarGrid";

import { renderScreen } from "./helpers/render";

const day = (date: string, over: Record<string, unknown> = {}) => ({
  date,
  studied_seconds: 0,
  questions_answered: 0,
  active: false,
  goal_met: false,
  ...over,
});

const noop = () => {};

test("fevereiro de 2026 começa no domingo e tem 28 dias", async () => {
  await renderScreen(<CalendarGrid year={2026} month={2} days={[]} today="2026-12-21" onPrev={noop} onNext={noop} />);
  expect(screen.getByText("fevereiro de 2026")).toBeTruthy();
  expect(screen.queryAllByTestId(/^day-/)).toHaveLength(28);
  expect(screen.queryAllByTestId(/^blank-/)).toHaveLength(0);
});

test("janeiro de 2026 começa numa quinta: 4 células vazias antes do dia 1", async () => {
  await renderScreen(<CalendarGrid year={2026} month={1} days={[]} today="2026-12-21" onPrev={noop} onNext={noop} />);
  expect(screen.queryAllByTestId(/^blank-/)).toHaveLength(4);
  expect(screen.queryAllByTestId(/^day-/)).toHaveLength(31);
});

test("o cabeçalho tem os sete dias da semana começando no domingo", async () => {
  await renderScreen(<CalendarGrid year={2026} month={2} days={[]} today="2026-12-21" onPrev={noop} onNext={noop} />);
  const heads = screen.getAllByTestId(/^weekday-/).map((n) => n.props.accessibilityLabel);
  expect(heads).toEqual(["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"]);
});

test("dia ativo tem rótulo textual com minutos, questões e estado", async () => {
  const days = [day("2026-02-10", { studied_seconds: 1500, questions_answered: 3, active: true })];
  await renderScreen(<CalendarGrid year={2026} month={2} days={days} today="2026-12-21" onPrev={noop} onNext={noop} />);
  expect(screen.getByLabelText("10 de fevereiro: 25 min estudados, 3 questões, dia ativo")).toBeTruthy();
});

test("dia com registro que não qualificou não diz dia ativo; sem registro diz sem atividade", async () => {
  const days = [day("2026-02-11", { studied_seconds: 120, questions_answered: 1 })];
  await renderScreen(<CalendarGrid year={2026} month={2} days={days} today="2026-12-21" onPrev={noop} onNext={noop} />);
  expect(screen.getByLabelText("11 de fevereiro: 2 min estudados, 1 questão")).toBeTruthy();
  expect(screen.getByLabelText("12 de fevereiro: sem atividade")).toBeTruthy();
});

test("o dia de hoje é marcado no rótulo", async () => {
  await renderScreen(<CalendarGrid year={2026} month={12} days={[]} today="2026-12-21" onPrev={noop} onNext={noop} />);
  expect(screen.getByLabelText("21 de dezembro (hoje): sem atividade")).toBeTruthy();
});

test("Próximo mês fica desabilitado no mês atual", async () => {
  await renderScreen(<CalendarGrid year={2026} month={12} days={[]} today="2026-12-21" onPrev={noop} onNext={noop} />);
  expect(screen.getByRole("button", { name: "Próximo mês" }).props.accessibilityState.disabled).toBe(true);
});

test("os botões chamam onPrev e onNext", async () => {
  const onPrev = jest.fn();
  const onNext = jest.fn();
  await renderScreen(<CalendarGrid year={2026} month={11} days={[]} today="2026-12-21" onPrev={onPrev} onNext={onNext} />);
  await fireEvent.press(screen.getByRole("button", { name: "Mês anterior" }));
  await fireEvent.press(screen.getByRole("button", { name: "Próximo mês" }));
  expect(onPrev).toHaveBeenCalledTimes(1);
  expect(onNext).toHaveBeenCalledTimes(1);
});

test("renderiza no tema escuro", async () => {
  const days = [day("2026-02-10", { active: true })];
  await renderScreen(<CalendarGrid year={2026} month={2} days={days} today="2026-12-21" onPrev={noop} onNext={noop} />, { scheme: "dark" });
  expect(screen.getByText("fevereiro de 2026")).toBeTruthy();
});
