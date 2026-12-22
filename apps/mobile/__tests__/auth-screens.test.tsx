import { fireEvent, screen, waitFor } from "@testing-library/react-native";

import { ApiError, api } from "@/api/client";
import LoginScreen from "@/app/(auth)/login";
import RegisterScreen from "@/app/(auth)/register";
import OnboardingScreen from "@/app/onboarding";
import { parseBrDate } from "@/lib/date";

import { renderScreen, router } from "./helpers/render";

jest.mock("expo-router", () => ({
  useRouter: () => require("./helpers/render").router,
  Link: ({ children }: { children: string }) => {
    const { Text } = require("react-native");
    return <Text>{children}</Text>;
  },
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => ({
  ...jest.requireActual("@/api/client"),
  api: jest.fn(),
}));

const apiMock = api as jest.Mock;

beforeEach(() => {
  apiMock.mockReset();
  router.replace.mockReset();
});

async function fill(label: string, value: string) {
  await fireEvent.changeText(screen.getByLabelText(label), value);
}

describe("cadastro", () => {
  test("senha de 7 caracteres mostra o erro e não chama a API", async () => {
    await renderScreen(<RegisterScreen />);
    await fill("E-mail", "ana@example.com");
    await fill("Senha", "1234567");
    await fireEvent.press(screen.getByLabelText("Criar conta"));
    expect(screen.getByText("A senha precisa de no mínimo 8 caracteres.")).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();
  });

  test("e-mail já cadastrado (409) mostra a mensagem", async () => {
    apiMock.mockRejectedValue(new ApiError(409, "E-mail ja cadastrado"));
    await renderScreen(<RegisterScreen />);
    await fill("E-mail", "ana@example.com");
    await fill("Senha", "senha-forte-123");
    await fireEvent.press(screen.getByLabelText("Criar conta"));
    expect(await screen.findByText("E-mail já cadastrado.")).toBeTruthy();
  });

  test("cadastro válido envia e-mail e senha e entra no app", async () => {
    apiMock.mockResolvedValue({ access_token: "a", refresh_token: "r", token_type: "bearer" });
    await renderScreen(<RegisterScreen />);
    await fill("E-mail", "ana@example.com");
    await fill("Senha", "senha-forte-123");
    await fireEvent.press(screen.getByLabelText("Criar conta"));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/"));
    expect(apiMock).toHaveBeenCalledWith("/auth/register", {
      method: "POST",
      body: { email: "ana@example.com", password: "senha-forte-123" },
    });
  });
});

describe("login", () => {
  test("credenciais erradas (401) mostram a mensagem", async () => {
    apiMock.mockRejectedValue(new ApiError(401, "Credenciais invalidas"));
    await renderScreen(<LoginScreen />);
    await fill("E-mail", "ana@example.com");
    await fill("Senha", "qualquer-coisa");
    await fireEvent.press(screen.getByLabelText("Entrar"));
    expect(await screen.findByText("E-mail ou senha incorretos.")).toBeTruthy();
  });

  test("sem internet mostra erro de conexão, não de senha", async () => {
    apiMock.mockRejectedValue(new ApiError(0, "Sem conexão", true));
    await renderScreen(<LoginScreen />);
    await fill("E-mail", "ana@example.com");
    await fill("Senha", "qualquer-coisa");
    await fireEvent.press(screen.getByLabelText("Entrar"));
    expect(await screen.findByText("Sem conexão com o servidor. Tente de novo.")).toBeTruthy();
  });
});

describe("limite de tentativas (429)", () => {
  const MESSAGE = "Muitas tentativas. Aguarde um pouco e tente de novo.";

  test("login mostra a mensagem de limite, não o erro genérico", async () => {
    apiMock.mockRejectedValue(new ApiError(429, "Muitas tentativas. Aguarde e tente de novo."));
    await renderScreen(<LoginScreen />);
    await fill("E-mail", "ana@example.com");
    await fill("Senha", "qualquer-coisa");
    await fireEvent.press(screen.getByLabelText("Entrar"));
    expect(await screen.findByText(MESSAGE)).toBeTruthy();
  });

  test("cadastro mostra a mensagem de limite", async () => {
    apiMock.mockRejectedValue(new ApiError(429, "Muitas tentativas. Aguarde e tente de novo."));
    await renderScreen(<RegisterScreen />);
    await fill("E-mail", "ana@example.com");
    await fill("Senha", "senha-forte-123");
    await fireEvent.press(screen.getByLabelText("Criar conta"));
    expect(await screen.findByText(MESSAGE)).toBeTruthy();
  });
});

describe("onboarding", () => {
  const subjects = [
    { id: "s-fis", name: "Física", is_catalog: true },
    { id: "s-mat", name: "Álgebra", is_catalog: true },
  ];

  beforeEach(() => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/subjects") return subjects;
      if (path === "/exams") return { id: "e1" };
      return { subject_id: "s-fis", daily_minutes: 20 };
    });
  });

  const puts = () => apiMock.mock.calls.filter(([p]) => String(p).startsWith("/enrollments"));
  const examPosts = () => apiMock.mock.calls.filter(([p]) => p === "/exams");

  test("sem disciplina escolhida, Continuar não envia nada", async () => {
    await renderScreen(<OnboardingScreen />);
    await screen.findByText("Física");
    await fireEvent.press(screen.getByLabelText("Continuar"));
    expect(puts()).toHaveLength(0);
  });

  test("sem data, envia só a matrícula com 20 minutos por padrão e nenhuma prova", async () => {
    await renderScreen(<OnboardingScreen />);
    await fireEvent.press(await screen.findByText("Física"));
    await fireEvent.press(screen.getByLabelText("Continuar"));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]).toEqual([
      "/enrollments/s-fis",
      { method: "PUT", body: { daily_minutes: 20 } },
    ]);
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/"));
    expect(examPosts()).toHaveLength(0);
  });

  test("ao salvar, a matrícula já fica no cache para as abas não voltarem ao onboarding", async () => {
    const { client } = await renderScreen(<OnboardingScreen />);
    client.setQueryData(["enrollments"], []); // as abas já tinham carregado a lista vazia
    await fireEvent.press(await screen.findByText("Física"));
    await fireEvent.press(screen.getByLabelText("Continuar"));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/"));
    expect(client.getQueryData(["enrollments"])).toEqual([
      { subject_id: "s-fis", daily_minutes: 20 },
    ]);
  });

  test("com data, grava a matrícula e depois cria a prova com a data em ISO", async () => {
    await renderScreen(<OnboardingScreen />);
    await fireEvent.press(await screen.findByText("Física"));
    await fill("Data da prova (dd/mm/aaaa)", "25/12/2026");
    await fireEvent.press(screen.getByLabelText("Continuar"));
    await waitFor(() => expect(examPosts()).toHaveLength(1));
    expect(puts()[0][1].body).toEqual({ daily_minutes: 20 });
    expect(examPosts()[0][1]).toEqual({
      method: "POST",
      body: { subject_id: "s-fis", title: "Prova", exam_date: "2026-12-25" },
    });
    const order = apiMock.mock.calls.map(([p]) => String(p));
    expect(order.indexOf("/enrollments/s-fis")).toBeLessThan(order.indexOf("/exams"));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/"));
  });

  test("se a prova falhar, avisa e não segue (a matrícula já ficou salva)", async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/subjects") return subjects;
      if (path === "/exams") throw new ApiError(422, "Erro 422");
      return { subject_id: "s-fis", daily_minutes: 20 };
    });
    await renderScreen(<OnboardingScreen />);
    await fireEvent.press(await screen.findByText("Física"));
    await fill("Data da prova (dd/mm/aaaa)", "25/12/1999");
    await fireEvent.press(screen.getByLabelText("Continuar"));
    expect(await screen.findByText("Não foi possível salvar a data da prova. Confira e tente de novo.")).toBeTruthy();
    expect(router.replace).not.toHaveBeenCalled();
  });

  test("menos de 5 minutos por dia mostra erro e não envia", async () => {
    await renderScreen(<OnboardingScreen />);
    await fireEvent.press(await screen.findByText("Física"));
    await fill("Minutos por dia", "3");
    await fireEvent.press(screen.getByLabelText("Continuar"));
    expect(screen.getByText("Use pelo menos 5 minutos por dia.")).toBeTruthy();
    expect(puts()).toHaveLength(0);
  });

  test("data inválida mostra erro e não envia", async () => {
    await renderScreen(<OnboardingScreen />);
    await fireEvent.press(await screen.findByText("Física"));
    await fill("Data da prova (dd/mm/aaaa)", "31/02/2026");
    await fireEvent.press(screen.getByLabelText("Continuar"));
    expect(screen.getByText("Data inválida. Use dd/mm/aaaa.")).toBeTruthy();
    expect(puts()).toHaveLength(0);
  });

  test("falha de rede ao carregar disciplinas oferece tentar de novo", async () => {
    apiMock.mockRejectedValue(new ApiError(0, "Sem conexão", true));
    await renderScreen(<OnboardingScreen />);
    expect(await screen.findByLabelText("Tentar de novo")).toBeTruthy();
  });
});

describe("parseBrDate", () => {
  test.each([
    ["25/12/2026", "2026-12-25"],
    ["01/01/2027", "2027-01-01"],
    ["", null],
    ["  ", null],
  ])("%s -> %s", (input, expected) => {
    expect(parseBrDate(input)).toBe(expected);
  });
  test.each(["31/02/2026", "2026-12-25", "1/1/26", "aa/bb/cccc", "32/01/2026"])(
    "%s é inválida",
    (input) => {
      expect(parseBrDate(input)).toBe("invalid");
    },
  );
});
