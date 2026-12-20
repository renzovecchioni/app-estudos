import { fireEvent, render, screen } from "@testing-library/react-native";

import { Button } from "@/ui/Button";
import { ChoiceRow } from "@/ui/ChoiceRow";
import { ProgressRing } from "@/ui/ProgressRing";

test("alternativa certa é anunciada com a palavra Certo", async () => {
  await render(<ChoiceRow letter="B" text="0,3" state="right" />);
  expect(screen.getByLabelText(/Certo/)).toBeTruthy();
});

test("alternativa errada é anunciada com a palavra Errado", async () => {
  await render(<ChoiceRow letter="A" text="0,48" state="wrong" />);
  expect(screen.getByLabelText(/Errado/)).toBeTruthy();
});

test("alternativa neutra não diz Certo nem Errado", async () => {
  await render(<ChoiceRow letter="C" text="0,12" state="idle" />);
  expect(screen.queryByLabelText(/Certo|Errado/)).toBeNull();
  expect(screen.getByText("0,12")).toBeTruthy();
});

test("toque na alternativa chama onPress", async () => {
  const onPress = jest.fn();
  await render(<ChoiceRow letter="A" text="x" state="idle" onPress={onPress} />);
  await fireEvent.press(screen.getByText("x"));
  expect(onPress).toHaveBeenCalledTimes(1);
});

test("botão desabilitado não chama onPress", async () => {
  const onPress = jest.fn();
  await render(<Button label="Começar" onPress={onPress} disabled />);
  await fireEvent.press(screen.getByText("Começar"));
  expect(onPress).not.toHaveBeenCalled();
});

test("botão habilitado chama onPress", async () => {
  const onPress = jest.fn();
  await render(<Button label="Começar" onPress={onPress} />);
  await fireEvent.press(screen.getByText("Começar"));
  expect(onPress).toHaveBeenCalledTimes(1);
});

test("anel mostra a porcentagem arredondada", async () => {
  await render(<ProgressRing value={0.58} />);
  expect(screen.getByText("58%")).toBeTruthy();
});

test("anel sem dados mostra traço e não 0%", async () => {
  await render(<ProgressRing value={null} />);
  expect(screen.getByText("—")).toBeTruthy();
  expect(screen.queryByText("0%")).toBeNull();
});
