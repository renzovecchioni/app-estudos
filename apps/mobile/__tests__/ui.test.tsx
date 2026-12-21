import { fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { StyleSheet } from "react-native";

import { Button } from "@/ui/Button";
import { ChoiceRow } from "@/ui/ChoiceRow";
import { EmptyState } from "@/ui/EmptyState";
import { ProgressRing } from "@/ui/ProgressRing";
import { Text } from "@/ui/Text";
import { darkColors, lightColors, ThemeProvider } from "@/ui/theme";

const inDark = (ui: ReactElement) => render(<ThemeProvider scheme="dark">{ui}</ThemeProvider>);
const flat = (el: { props: { style?: unknown } }) => StyleSheet.flatten(el.props.style as never) as Record<string, unknown>;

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

test("Text: caption é discreto, título tem 32 e onPastel fica escuro no tema escuro", async () => {
  await render(<Text variant="caption">nota</Text>);
  expect(flat(screen.getByText("nota")).color).toBe(lightColors.muted);
  await render(<Text variant="title">Título</Text>);
  expect(flat(screen.getByText("Título")).fontSize).toBe(32);
  await inDark(<Text tone="onPastel">sobre pastel</Text>);
  expect(flat(screen.getByText("sobre pastel")).color).toBe("#111111");
  await inDark(<Text tone="onPastelMuted">nota pastel</Text>);
  expect(flat(screen.getByText("nota pastel")).color).toBe(darkColors.onPastelMuted);
});

test("Botão primário usa o texto invertido no tema escuro", async () => {
  await inDark(<Button label="Começar" onPress={() => {}} />);
  expect(flat(screen.getByText("Começar")).color).toBe(darkColors.inverse);
  expect(flat(screen.getByRole("button")).backgroundColor).toBe(darkColors.ink);
});

test("Anel sobre o fundo escuro não usa a cor escura de pastel", async () => {
  await inDark(<ProgressRing value={0.58} tone="onBackground" />);
  expect(flat(screen.getByText("58%")).color).toBe(darkColors.ink);
});

test("Anel padrão (sobre pastel) mantém a cor escura nos dois temas", async () => {
  await inDark(<ProgressRing value={0.58} />);
  expect(flat(screen.getByText("58%")).color).toBe(darkColors.onPastel);
});

test("EmptyState mostra título e mensagem e não tem botões", async () => {
  await render(<EmptyState title="Em construção" message="Aqui vai ficar o feed." />);
  expect(screen.getByText("Em construção")).toBeTruthy();
  expect(screen.getByText("Aqui vai ficar o feed.")).toBeTruthy();
  expect(screen.queryAllByRole("button")).toHaveLength(0);
});
