import { act, fireEvent, screen, waitFor, within } from "@testing-library/react-native";

import NovoScreen from "@/app/(tabs)/rede/novo";
import { ApiError, api } from "@/api/client";
import type { Me, PostIn, PostOut } from "@/api/types";
import { newPostHref } from "@/features/rede/routes";
import * as upload from "@/lib/upload";

import { renderScreen } from "./helpers/render";

const mockRouter = { replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => ({}) }));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => require("./helpers/client").mockClient());
jest.mock("@/lib/upload", () => ({
  ...jest.requireActual("@/lib/upload"),
  pickPdf: jest.fn(),
  pickImage: jest.fn(),
}));

const apiMock = api as jest.Mock;
const pickImage = upload.pickImage as jest.Mock;
const pickPdf = upload.pickPdf as jest.Mock;

const me = (over: Partial<Me> = {}): Me => ({
  id: "u1",
  email: "ana@x.com",
  birth_date: "2000-01-01",
  username: "ana",
  display_name: "Ana",
  bio: null,
  timezone: "America/Sao_Paulo",
  profile_visibility: "public",
  avatar_file_id: null,
  interests: [],
  is_restricted_minor: false,
  ...over,
});

const card = (id: string, name: string) => ({
  subject_id: id,
  name,
  is_catalog: true,
  exam_date: null,
  daily_minutes: 20,
  topic_count: 2,
  studied_seconds: 0,
  answered: 0,
  correct: 0,
  accuracy: null,
  progress: null,
});

const created = (over: Partial<PostOut> = {}) =>
  ({
    id: "p-novo",
    author: { id: "u1", username: "ana", display_name: "Ana", avatar_file_id: null },
    kind: "text",
    ...over,
  }) as PostOut;

type UploadResult = { id: string; mime: string; size_bytes: number } | Error | Promise<unknown>;
type Server = {
  me?: Me;
  streak?: number;
  weekSeconds?: number;
  /** Respostas de `POST /files`, na ordem; vazio = imagem `f<n>`. */
  uploads?: UploadResult[];
  /** Erro de `DELETE /files/{id}`. */
  deleteError?: Error;
  /** Resposta de `POST /posts`. */
  post?: () => unknown;
};

let fileCount = 0;
function serve(server: Server = {}) {
  fileCount = 0;
  const uploads = [...(server.uploads ?? [])];
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    if (path === "/me") return server.me ?? me();
    if (path === "/learn/subjects") return [card("s1", "Física"), card("s2", "Química")];
    if (path === "/subjects/s1/topics") return [{ id: "t1", subject_id: "s1", name: "Cinemática" }];
    if (path === "/subjects/s2/topics") return [{ id: "t2", subject_id: "s2", name: "Ácidos" }];
    if (path === "/activity/streak")
      return { current: server.streak ?? 5, longest: 9, active_days_total: 20, today: {}, goal_minutes: 30, min_seconds: 300, min_questions: 5 };
    if (path === "/learn/overview?period=week") return { studied_seconds_last_7d: server.weekSeconds ?? 5400 };
    if (path === "/files" && init?.method === "POST") {
      const next = uploads.shift();
      if (next instanceof Error) throw next;
      if (next) return next;
      fileCount += 1;
      return { id: `f${fileCount}`, mime: "image/jpeg", size_bytes: 10 };
    }
    if (path.startsWith("/files/") && init?.method === "DELETE") {
      if (server.deleteError) throw server.deleteError;
      return undefined;
    }
    if (path === "/posts" && init?.method === "POST") {
      const result = server.post ? server.post() : created();
      if (result instanceof Error) throw result;
      return result;
    }
    throw new Error(`rota inesperada ${path}`);
  });
}

const sentPosts = () =>
  apiMock.mock.calls.filter(([p, i]) => p === "/posts" && i?.method === "POST").map(([, i]) => i.body as PostIn);
/** O corpo sem a chave de idempotência, que é sorteada (ver "Nova publicação: idempotência"). */
const posts = () => sentPosts().map(({ client_id: _key, ...body }) => body);

const deletes = () =>
  apiMock.mock.calls.filter(([p, i]) => String(p).startsWith("/files/") && i?.method === "DELETE").map(([p]) => p);

const image = (name = "foto.jpg") => ({ uri: `file:///${name}`, name, mimeType: "image/jpeg" });
const pdf = (name = "aula.pdf") => ({ uri: `file:///${name}`, name, mimeType: "application/pdf" });

const publish = () => screen.getByLabelText("Publicar");
const isDisabled = (el: { props: { accessibilityState?: { disabled?: boolean } } }) =>
  !!el.props.accessibilityState?.disabled;

async function open(server: Server = {}) {
  serve(server);
  const view = await renderScreen(<NovoScreen />);
  await screen.findByLabelText("Publicar");
  return view;
}
const kind = async (label: string) => fireEvent.press(screen.getByRole("button", { name: label }));
const type = async (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);
// Espera o elemento: `open` só garante o "Publicar", e as matérias podem chegar depois.
const press = async (label: string) => fireEvent.press(await screen.findByLabelText(label));
const attach = async (picker: jest.Mock, file: unknown) => {
  picker.mockResolvedValueOnce(file);
  await press(picker === pickImage ? "Anexar imagem" : "Anexar PDF");
};

let consoleError: jest.SpyInstance;
beforeEach(() => {
  apiMock.mockReset();
  pickImage.mockReset();
  pickPdf.mockReset();
  Object.values(mockRouter).forEach((f) => f.mockReset());
  mockRouter.canGoBack.mockReturnValue(true);
  consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => consoleError.mockRestore());

test("a rota de nova publicação é a tela criada", () => {
  expect(newPostHref()).toBe("/rede/novo");
});

// --- quem vê o formulário ---------------------------------------------------------------------

describe("Nova publicação: quem pode publicar", () => {
  test("adulto com username e perfil público vê o formulário e os sete tipos", async () => {
    await open();
    expect(screen.getByText("Nova publicação")).toBeTruthy();
    for (const k of ["Texto", "Dúvida", "Questão", "Resumo", "Material", "Conquista", "Rotina"]) {
      expect(screen.getByRole("button", { name: k })).toBeTruthy();
    }
    expect(screen.getByText("0/5000")).toBeTruthy();
  });

  test("menor restrito vê o aviso no lugar do formulário", async () => {
    serve({ me: me({ is_restricted_minor: true, birth_date: "2012-01-01" }) });
    await renderScreen(<NovoScreen />);
    expect(await screen.findByText(/é preciso ter 18 anos ou mais/)).toBeTruthy();
    expect(screen.queryByLabelText("Publicar")).toBeNull();
    expect(screen.queryByLabelText("Texto da publicação")).toBeNull();
  });

  test("sem username vê o aviso no lugar do formulário", async () => {
    serve({ me: me({ username: null }) });
    await renderScreen(<NovoScreen />);
    expect(await screen.findByText(/escolha um nome de usuário/)).toBeTruthy();
    expect(screen.queryByLabelText("Publicar")).toBeNull();
  });

  test("adulto com perfil privado vê o aviso de perfil privado, sem formulário", async () => {
    serve({ me: me({ profile_visibility: "private" }) });
    await renderScreen(<NovoScreen />);
    expect(await screen.findByText(/Seu perfil é privado/)).toBeTruthy();
    expect(screen.queryByLabelText("Publicar")).toBeNull();
    expect(screen.queryByLabelText("Texto da publicação")).toBeNull();
  });

  test("Cancelar volta ao feed", async () => {
    await open();
    await press("Cancelar");
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
  });
});

// --- corpo enviado por tipo -------------------------------------------------------------------

describe("Nova publicação: corpo por tipo", () => {
  test("texto envia kind, visibilidade e corpo; título vazio não vai", async () => {
    await open();
    expect(isDisabled(publish())).toBe(true);
    await type("Texto da publicação", "  Revisei óptica hoje  ");
    expect(isDisabled(publish())).toBe(false);
    await fireEvent.press(publish());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({ kind: "text", visibility: "public", body: "Revisei óptica hoje" });
  });

  test("texto só com título não basta (a API exige corpo ou anexo)", async () => {
    await open();
    await type("Título", "Só o título");
    expect(isDisabled(publish())).toBe(true);
    expect(screen.getByText("Escreva um texto ou anexe um arquivo.")).toBeTruthy();
  });

  test.each([
    ["Dúvida", "doubt"],
    ["Resumo", "summary"],
    ["Material", "material"],
  ])("%s aceita só o título e envia kind %s", async (label, apiKind) => {
    await open();
    await kind(label);
    expect(isDisabled(publish())).toBe(true);
    await type("Título", "Lei de Snell");
    expect(isDisabled(publish())).toBe(false);
    await fireEvent.press(publish());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({ kind: apiKind, visibility: "public", title: "Lei de Snell" });
  });

  test("dúvida com título, corpo, matéria e assunto envia tudo", async () => {
    await open();
    await kind("Dúvida");
    await type("Título", "Por que o denominador muda?");
    await type("Texto da publicação", "Não entendi a inversão.");
    await press("Matéria Física");
    await fireEvent.press(await screen.findByLabelText("Assunto Cinemática", {}, { timeout: 4000 }));
    await fireEvent.press(publish());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({
      kind: "doubt",
      visibility: "public",
      title: "Por que o denominador muda?",
      body: "Não entendi a inversão.",
      subject_id: "s1",
      topic_id: "t1",
    });
  });

  test("o assunto só aparece depois de escolher a matéria e trocar a matéria o limpa", async () => {
    await open();
    expect(screen.queryByText("Assunto (opcional)")).toBeNull();
    await press("Matéria Física");
    await fireEvent.press(await screen.findByLabelText("Assunto Cinemática", {}, { timeout: 4000 }));
    expect(screen.getByLabelText("Assunto Cinemática").props.accessibilityState.selected).toBe(true);
    await press("Matéria Química");
    expect(await screen.findByLabelText("Assunto Ácidos", {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByLabelText("Assunto Cinemática")).toBeNull();
    await type("Texto da publicação", "oi");
    await fireEvent.press(publish());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({ kind: "text", visibility: "public", body: "oi", subject_id: "s2" });
  });

  test("Sem matéria remove matéria e assunto", async () => {
    await open();
    await press("Matéria Física");
    await fireEvent.press(await screen.findByLabelText("Assunto Cinemática", {}, { timeout: 4000 }));
    await press("Sem matéria");
    await type("Texto da publicação", "oi");
    await fireEvent.press(publish());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({ kind: "text", visibility: "public", body: "oi" });
  });
});

// --- corpo: contador e limite -----------------------------------------------------------------

describe("Nova publicação: contador do texto", () => {
  test("mostra N/5000 e aceita exatamente 5000", async () => {
    await open();
    await type("Texto da publicação", "a".repeat(5000));
    expect(screen.getByText("5000/5000")).toBeTruthy();
    expect(isDisabled(publish())).toBe(false);
  });

  test("acima de 5000 bloqueia, avisa e volta a liberar ao cortar", async () => {
    await open();
    await type("Texto da publicação", "a".repeat(5001));
    expect(screen.getByText("5001/5000")).toBeTruthy();
    expect(screen.getAllByText("O texto passa de 5000 caracteres.").length).toBeGreaterThan(0);
    expect(isDisabled(publish())).toBe(true);
    await type("Texto da publicação", "a".repeat(4999));
    expect(isDisabled(publish())).toBe(false);
  });

  test("conta caracteres e não unidades UTF-16 (emoji vale 1)", async () => {
    await open();
    await type("Texto da publicação", "😀".repeat(5000));
    expect(screen.getByText("5000/5000")).toBeTruthy();
    expect(isDisabled(publish())).toBe(false);
  });
});

// --- questão ----------------------------------------------------------------------------------

describe("Nova publicação: questão", () => {
  const fillChoices = async (a: string, b: string) => {
    await type("Alternativa A", a);
    await type("Alternativa B", b);
  };

  test("com alternativas envia statement, choices, correct_index e explicação", async () => {
    await open();
    await kind("Questão");
    await type("Enunciado", "  Quanto é 2 + 2?  ");
    await fillChoices("3", "4");
    await press("Marcar alternativa B como correta");
    await type("Explicação (opcional)", "Soma simples.");
    await fireEvent.press(publish());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({
      kind: "question",
      visibility: "public",
      question: { statement: "Quanto é 2 + 2?", choices: ["3", "4"], correct_index: 1, explanation: "Soma simples." },
    });
  });

  test("sem explicação a chave não vai", async () => {
    await open();
    await kind("Questão");
    await type("Enunciado", "Quanto?");
    await fillChoices("3", "4");
    await press("Marcar alternativa A como correta");
    await fireEvent.press(publish());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].question).toEqual({ statement: "Quanto?", choices: ["3", "4"], correct_index: 0 });
  });

  test("a alternativa correta marcada mostra ícone e texto, não só cor", async () => {
    await open();
    await kind("Questão");
    await press("Marcar alternativa B como correta");
    const marked = screen.getByLabelText("Alternativa B é a correta");
    expect(marked.props.accessibilityState.selected).toBe(true);
    expect(within(marked).getByText("Correta")).toBeTruthy();
    // marcar a A passa a marca para a A
    await press("Marcar alternativa A como correta");
    expect(screen.getByLabelText("Alternativa A é a correta")).toBeTruthy();
    expect(screen.queryByLabelText("Alternativa B é a correta")).toBeNull();
  });

  test("correta não marcada bloqueia e explica", async () => {
    await open();
    await kind("Questão");
    await type("Enunciado", "Quanto?");
    await fillChoices("3", "4");
    expect(isDisabled(publish())).toBe(true);
    expect(screen.getByText("Marque a alternativa correta.")).toBeTruthy();
  });

  test("alternativas repetidas (sem diferenciar caixa e espaços) bloqueiam", async () => {
    await open();
    await kind("Questão");
    await type("Enunciado", "Quanto?");
    await fillChoices("Sim  quase", " sim QUASE ");
    await press("Marcar alternativa A como correta");
    expect(isDisabled(publish())).toBe(true);
    expect(screen.getByText("As alternativas precisam ser diferentes entre si.")).toBeTruthy();
    await type("Alternativa B", "Não");
    expect(isDisabled(publish())).toBe(false);
  });

  test("alternativa vazia e enunciado vazio bloqueiam", async () => {
    await open();
    await kind("Questão");
    await fillChoices("3", "   ");
    await press("Marcar alternativa A como correta");
    expect(isDisabled(publish())).toBe(true);
    expect(screen.getByText("Escreva o enunciado da questão.")).toBeTruthy();
    await type("Enunciado", "Quanto?");
    expect(screen.getByText("Preencha todas as alternativas.")).toBeTruthy();
    await type("Alternativa B", "4");
    expect(isDisabled(publish())).toBe(false);
  });

  test("de 2 a 6 alternativas: adiciona até 6, remove até 2", async () => {
    await open();
    await kind("Questão");
    expect(screen.queryByLabelText("Remover alternativa A")).toBeNull(); // só 2: não remove
    for (const letter of ["C", "D", "E", "F"]) {
      await press("Adicionar alternativa");
      expect(screen.getByLabelText(`Alternativa ${letter}`)).toBeTruthy();
    }
    expect(isDisabled(screen.getByLabelText("Adicionar alternativa"))).toBe(true);
    expect(screen.getByText("Máximo de 6 alternativas")).toBeTruthy();
    await press("Remover alternativa F");
    expect(screen.queryByLabelText("Alternativa F")).toBeNull();
    expect(isDisabled(screen.getByLabelText("Adicionar alternativa"))).toBe(false);
  });

  test("remover alternativa antes da correta mantém a marca na mesma alternativa", async () => {
    await open();
    await kind("Questão");
    await press("Adicionar alternativa");
    await type("Enunciado", "Q?");
    await type("Alternativa A", "um");
    await type("Alternativa B", "dois");
    await type("Alternativa C", "três");
    await press("Marcar alternativa C como correta");
    await press("Remover alternativa A");
    await fireEvent.press(publish());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].question).toEqual({ statement: "Q?", choices: ["dois", "três"], correct_index: 1 });
  });

  test("remover a alternativa correta desmarca e bloqueia", async () => {
    await open();
    await kind("Questão");
    await press("Adicionar alternativa");
    await type("Enunciado", "Q?");
    await type("Alternativa A", "um");
    await type("Alternativa B", "dois");
    await type("Alternativa C", "três");
    await press("Marcar alternativa B como correta");
    await press("Remover alternativa B");
    expect(isDisabled(publish())).toBe(true);
    expect(screen.getByText("Marque a alternativa correta.")).toBeTruthy();
  });

  test("Sem alternativas (discursiva) envia só o enunciado e esconde as alternativas", async () => {
    await open();
    await kind("Questão");
    await type("Enunciado", "Explique a lei de Snell.");
    await fireEvent.press(screen.getByRole("button", { name: "Sem alternativas" }));
    expect(screen.queryByLabelText("Alternativa A")).toBeNull();
    await fireEvent.press(publish());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({
      kind: "question",
      visibility: "public",
      question: { statement: "Explique a lei de Snell." },
    });
    expect("choices" in (posts()[0].question as object)).toBe(false);
  });

  test("discursiva com explicação a envia, sem correct_index", async () => {
    await open();
    await kind("Questão");
    await fireEvent.press(screen.getByRole("button", { name: "Sem alternativas" }));
    await type("Enunciado", "Por quê?");
    await type("Explicação (opcional)", "Porque sim.");
    await fireEvent.press(publish());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].question).toEqual({ statement: "Por quê?", explanation: "Porque sim." });
  });

  test("enunciado acima de 1000 bloqueia", async () => {
    await open();
    await kind("Questão");
    await fireEvent.press(screen.getByRole("button", { name: "Sem alternativas" }));
    await type("Enunciado", "a".repeat(1001));
    expect(isDisabled(publish())).toBe(true);
    await type("Enunciado", "a".repeat(1000));
    expect(isDisabled(publish())).toBe(false);
  });

  test("trocar de tipo e voltar guarda o que foi digitado", async () => {
    await open();
    await kind("Questão");
    await type("Enunciado", "Quanto?");
    await kind("Texto");
    await kind("Questão");
    expect(screen.getByLabelText("Enunciado").props.value).toBe("Quanto?");
  });
});

// --- anexos -----------------------------------------------------------------------------------

describe("Nova publicação: anexos", () => {
  test("a imagem sobe por /files e o id entra em attachment_file_ids", async () => {
    await open();
    await attach(pickImage, image("praia.jpg"));
    expect(await screen.findByText("praia.jpg")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("Enviado")).toBeTruthy());
    const upload = apiMock.mock.calls.find(([p]) => p === "/files");
    expect(upload[1].method).toBe("POST");
    expect(upload[1].body).toBeInstanceOf(FormData);
    // anexo sozinho basta para texto
    expect(isDisabled(publish())).toBe(false);
    await fireEvent.press(publish());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({ kind: "text", visibility: "public", attachment_file_ids: ["f1"] });
  });

  test("PDF e imagem entram na ordem escolhida", async () => {
    await open({ uploads: [{ id: "a", mime: "application/pdf", size_bytes: 1 }, { id: "b", mime: "image/png", size_bytes: 1 }] });
    await attach(pickPdf, pdf("aula.pdf"));
    await screen.findByText("aula.pdf");
    await attach(pickImage, image("foto.png"));
    await screen.findByText("foto.png");
    await waitFor(() => expect(screen.getAllByText("Enviado")).toHaveLength(2));
    await fireEvent.press(publish());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].attachment_file_ids).toEqual(["a", "b"]);
  });

  test("cancelar o seletor não cria anexo", async () => {
    await open();
    await attach(pickImage, null);
    expect(screen.queryByText("Enviando…")).toBeNull();
    expect(apiMock.mock.calls.some(([p]) => p === "/files")).toBe(false);
  });

  test("o quinto anexo é recusado na tela: botões desabilitados com o motivo", async () => {
    await open();
    for (let i = 1; i <= 4; i++) {
      await attach(pickImage, image(`f${i}.jpg`));
      await screen.findByText(`f${i}.jpg`);
    }
    await waitFor(() => expect(screen.getAllByText("Enviado")).toHaveLength(4));
    expect(screen.getByText("Máximo de 4 anexos")).toBeTruthy();
    expect(isDisabled(screen.getByLabelText("Anexar imagem"))).toBe(true);
    expect(isDisabled(screen.getByLabelText("Anexar PDF"))).toBe(true);
    pickImage.mockResolvedValue(image("quinta.jpg"));
    await press("Anexar imagem");
    expect(pickImage).toHaveBeenCalledTimes(4);
    expect(apiMock.mock.calls.filter(([p]) => p === "/files")).toHaveLength(4);
  });

  test("remover um anexo o tira do envio e libera a vaga", async () => {
    await open();
    await attach(pickImage, image("um.jpg"));
    await screen.findByText("um.jpg");
    await attach(pickImage, image("dois.jpg"));
    await screen.findByText("dois.jpg");
    await waitFor(() => expect(screen.getAllByText("Enviado")).toHaveLength(2));
    await press("Remover anexo um.jpg");
    expect(screen.queryByText("um.jpg")).toBeNull();
    await fireEvent.press(publish());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].attachment_file_ids).toEqual(["f2"]);
  });

  test("durante o envio mostra Enviando… e Publicar fica desabilitado", async () => {
    let release!: (v: unknown) => void;
    const slow = new Promise((resolve) => (release = resolve));
    await open({ uploads: [slow] });
    await type("Texto da publicação", "olá");
    expect(isDisabled(publish())).toBe(false);
    await attach(pickImage, image("lenta.jpg"));
    expect(await screen.findByText("Enviando…")).toBeTruthy();
    expect(isDisabled(publish())).toBe(true);
    expect(screen.getByText("Aguarde o envio dos anexos.")).toBeTruthy();
    await act(async () => release({ id: "lenta", mime: "image/jpeg", size_bytes: 1 }));
    await waitFor(() => expect(screen.getByText("Enviado")).toBeTruthy());
    expect(isDisabled(publish())).toBe(false);
  });

  test("remover um anexo ainda enviando o descarta mesmo quando o envio termina", async () => {
    let release!: (v: unknown) => void;
    const slow = new Promise((resolve) => (release = resolve));
    await open({ uploads: [slow] });
    await type("Texto da publicação", "olá");
    await attach(pickImage, image("lenta.jpg"));
    await screen.findByText("Enviando…");
    await press("Remover anexo lenta.jpg");
    await act(async () => release({ id: "lenta", mime: "image/jpeg", size_bytes: 1 }));
    expect(screen.queryByText("lenta.jpg")).toBeNull();
    await fireEvent.press(publish());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({ kind: "text", visibility: "public", body: "olá" });
  });

  test("envio que falha mostra o erro, bloqueia Publicar e permite tentar de novo", async () => {
    await open({ uploads: [new ApiError(500, "Erro 500")] });
    await type("Texto da publicação", "olá");
    await attach(pickImage, image("ruim.jpg"));
    expect(await screen.findByText(/Falhou/)).toBeTruthy();
    expect(isDisabled(publish())).toBe(true);
    expect(screen.getByText("Há um anexo que falhou: tente de novo ou remova.")).toBeTruthy();
    await press("Tentar de novo: ruim.jpg");
    await waitFor(() => expect(screen.getByText("Enviado")).toBeTruthy());
    expect(screen.queryByText(/Falhou/)).toBeNull();
    expect(isDisabled(publish())).toBe(false);
    await fireEvent.press(publish());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].attachment_file_ids).toEqual(["f1"]);
  });

  test("remover o anexo que falhou libera Publicar", async () => {
    await open({ uploads: [new ApiError(500, "Erro 500")] });
    await type("Texto da publicação", "olá");
    await attach(pickImage, image("ruim.jpg"));
    await screen.findByText(/Falhou/);
    await press("Remover anexo ruim.jpg");
    expect(isDisabled(publish())).toBe(false);
  });

  test.each([
    [413, "Arquivo maior que 10 MB."],
    [415, "Use PDF, PNG, JPEG ou WebP."],
    [422, "Imagem inválida. Use PNG, JPEG ou WebP."],
    [429, "Muitos envios em pouco tempo ou arquivos enviados e ainda sem uso. Aguarde e tente de novo."],
  ])("upload com erro %s mostra a mensagem em português", async (status, message) => {
    await open({ uploads: [new ApiError(status, status === 422 ? "Imagem invalida" : "x")] });
    await attach(pickImage, image("x.jpg"));
    expect(await screen.findByText(new RegExp(message.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))).toBeTruthy();
  });

  test("sem rede no upload avisa e deixa tentar de novo", async () => {
    await open({ uploads: [new ApiError(0, "Sem conexão com o servidor", true)] });
    await attach(pickImage, image("x.jpg"));
    expect(await screen.findByText(/Sem conexão com a internet/)).toBeTruthy();
    expect(screen.getByLabelText("Tentar de novo: x.jpg")).toBeTruthy();
  });

  test("falha ao abrir o seletor mostra mensagem e não cria anexo", async () => {
    await open();
    pickImage.mockRejectedValueOnce(new Error("sem permissão"));
    await press("Anexar imagem");
    expect(await screen.findByText("Não foi possível abrir o seletor de arquivos.")).toBeTruthy();
  });
});

// --- rotina -----------------------------------------------------------------------------------

describe("Nova publicação: rotina", () => {
  test("sem imagem fica desabilitada e explica", async () => {
    await open();
    await kind("Rotina");
    await type("Título", "Minha semana");
    await type("Texto da publicação", "Seg: física");
    expect(isDisabled(publish())).toBe(true);
    expect(screen.getByText("Adicione ao menos uma imagem da rotina.")).toBeTruthy();
  });

  test("só com PDF continua desabilitada (a API exige imagem)", async () => {
    await open({ uploads: [{ id: "p1", mime: "application/pdf", size_bytes: 1 }] });
    await kind("Rotina");
    await attach(pickPdf, pdf());
    await waitFor(() => expect(screen.getByText("Enviado")).toBeTruthy());
    expect(isDisabled(publish())).toBe(true);
  });

  test("com imagem enviada publica a rotina", async () => {
    await open();
    await kind("Rotina");
    await attach(pickImage, image("semana.jpg"));
    await waitFor(() => expect(screen.getByText("Enviado")).toBeTruthy());
    expect(isDisabled(publish())).toBe(false);
    await fireEvent.press(publish());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({ kind: "routine", visibility: "public", attachment_file_ids: ["f1"] });
  });

  test("a imagem que ainda está enviando não conta", async () => {
    let release!: (v: unknown) => void;
    await open({ uploads: [new Promise((r) => (release = r))] });
    await kind("Rotina");
    await attach(pickImage, image("semana.jpg"));
    await screen.findByText("Enviando…");
    expect(isDisabled(publish())).toBe(true);
    await act(async () => release({ id: "i", mime: "image/webp", size_bytes: 1 }));
    await waitFor(() => expect(isDisabled(publish())).toBe(false));
  });
});

// --- conquista --------------------------------------------------------------------------------

describe("Nova publicação: conquista", () => {
  test("sequência abaixo do mínimo mostra os números reais e não deixa publicar", async () => {
    await open({ streak: 2 });
    await kind("Conquista");
    expect(await screen.findByText(/Sua sequência atual: 2 dias/)).toBeTruthy();
    expect(screen.getByText("Você precisa de uma sequência de pelo menos 3 dias para compartilhar.")).toBeTruthy();
    expect(isDisabled(publish())).toBe(true);
    await fireEvent.press(publish());
    expect(posts()).toHaveLength(0);
  });

  test("com o mínimo mostra o valor do servidor e envia só o tipo", async () => {
    await open({ streak: 5 });
    await kind("Conquista");
    expect(await screen.findByText(/Sua sequência atual: 5 dias/)).toBeTruthy();
    await waitFor(() => expect(isDisabled(publish())).toBe(false));
    expect(screen.queryByLabelText("Texto da publicação")).toBeNull();
    await fireEvent.press(publish());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({ kind: "achievement", visibility: "public", achievement_type: "streak" });
  });

  test("mínimo exato (3 dias) vale", async () => {
    await open({ streak: 3 });
    await kind("Conquista");
    await screen.findByText(/Sua sequência atual: 3 dias/);
    await waitFor(() => expect(isDisabled(publish())).toBe(false));
  });

  test("estudo da semana abaixo de 60 min mostra o motivo", async () => {
    await open({ weekSeconds: 59 * 60 + 59 });
    await kind("Conquista");
    await fireEvent.press(screen.getByRole("button", { name: "Estudo da semana" }));
    expect(await screen.findByText(/Nos últimos 7 dias você estudou 59 min/)).toBeTruthy();
    expect(screen.getByText("Você precisa de pelo menos 60 minutos de estudo nos últimos 7 dias para compartilhar.")).toBeTruthy();
    expect(isDisabled(publish())).toBe(true);
  });

  test("estudo da semana com 90 min envia week_study e título opcional", async () => {
    await open({ weekSeconds: 5400 });
    await kind("Conquista");
    await fireEvent.press(screen.getByRole("button", { name: "Estudo da semana" }));
    expect(await screen.findByText(/Nos últimos 7 dias você estudou 1 h 30 min/)).toBeTruthy();
    await type("Título", "Semana forte");
    await waitFor(() => expect(isDisabled(publish())).toBe(false));
    await fireEvent.press(publish());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({
      kind: "achievement",
      visibility: "public",
      title: "Semana forte",
      achievement_type: "week_study",
    });
  });

  test("enquanto o valor carrega não deixa publicar", async () => {
    serve({ streak: 5 });
    const base = apiMock.getMockImplementation()!;
    let release!: () => void;
    apiMock.mockImplementation(async (path: string, init?: unknown) => {
      if (path === "/activity/streak") await new Promise<void>((r) => (release = r));
      return base(path, init);
    });
    await renderScreen(<NovoScreen />);
    await screen.findByLabelText("Publicar");
    await kind("Conquista");
    expect(await screen.findByText("Carregando sua sequência…")).toBeTruthy();
    expect(isDisabled(publish())).toBe(true);
    await act(async () => release());
    await waitFor(() => expect(isDisabled(publish())).toBe(false));
  });

  test("erro ao ler a sequência mostra tentar de novo e bloqueia", async () => {
    serve({ streak: 5 });
    const base = apiMock.getMockImplementation()!;
    let fail = true;
    apiMock.mockImplementation(async (path: string, init?: unknown) => {
      if (path === "/activity/streak" && fail) throw new ApiError(500, "Erro 500");
      return base(path, init);
    });
    await renderScreen(<NovoScreen />);
    await screen.findByLabelText("Publicar");
    await kind("Conquista");
    expect(await screen.findByText("Não foi possível carregar sua sequência.")).toBeTruthy();
    expect(isDisabled(publish())).toBe(true);
    fail = false;
    await fireEvent.press(screen.getByLabelText("Tentar de novo"));
    await waitFor(() => expect(isDisabled(publish())).toBe(false));
  });

  test("o servidor recusa com 422 mesmo assim: a mensagem vem em português", async () => {
    await open({ streak: 5, post: () => new ApiError(422, "Ainda nao ha o que compartilhar") });
    await kind("Conquista");
    await waitFor(() => expect(isDisabled(publish())).toBe(false));
    await fireEvent.press(publish());
    expect(await screen.findByText("Ainda não há o que compartilhar. Confira sua sequência e tente de novo.")).toBeTruthy();
  });
});

// --- visibilidade -----------------------------------------------------------------------------

describe("Nova publicação: visibilidade", () => {
  test("perfil público começa em Qualquer pessoa e deixa escolher Só seguidores", async () => {
    await open();
    expect(screen.getByRole("button", { name: "Qualquer pessoa" }).props.accessibilityState.selected).toBe(true);
    await fireEvent.press(screen.getByRole("button", { name: "Só seguidores" }));
    await type("Texto da publicação", "oi");
    await fireEvent.press(publish());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].visibility).toBe("followers");
  });

  test("perfil só para seguidores fixa Só seguidores com a explicação", async () => {
    await open({ me: me({ profile_visibility: "followers" }) });
    expect(screen.getByText("Seu perfil é só para seguidores; suas publicações também.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Qualquer pessoa" })).toBeNull();
    expect(screen.getAllByText("Só seguidores").length).toBeGreaterThan(0);
    await type("Texto da publicação", "oi");
    await fireEvent.press(publish());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].visibility).toBe("followers");
  });
});

// --- envio e erros ----------------------------------------------------------------------------

describe("Nova publicação: envio", () => {
  test("sucesso volta ao feed e relê os feeds e as publicações do perfil", async () => {
    const { client } = await open();
    const spy = jest.spyOn(client, "invalidateQueries");
    await type("Texto da publicação", "oi");
    await fireEvent.press(publish());
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalledTimes(1));
    expect(mockRouter.replace).not.toHaveBeenCalled();
    const keys = spy.mock.calls.map(([f]) => JSON.stringify((f as { queryKey: unknown }).queryKey));
    expect(keys).toContain(JSON.stringify(["social", "feed"]));
    expect(keys).toContain(JSON.stringify(["social", "profile-posts", "ana"]));
  });

  test("sem histórico (aberta direto) vai para a Rede", async () => {
    mockRouter.canGoBack.mockReturnValue(false);
    await open();
    await type("Texto da publicação", "oi");
    await fireEvent.press(publish());
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/rede"));
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  test("duplo toque em Publicar cria um post só", async () => {
    let release!: (v: unknown) => void;
    await open({ post: () => new Promise((r) => (release = r)) as never });
    await type("Texto da publicação", "oi");
    const button = publish();
    await fireEvent.press(button);
    await fireEvent.press(button);
    await fireEvent.press(button);
    expect(posts()).toHaveLength(1);
    expect(isDisabled(screen.getByLabelText("Publicando…"))).toBe(true);
    await act(async () => release(created()));
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalledTimes(1));
    expect(posts()).toHaveLength(1);
  });

  test("dois toques no mesmo instante (antes de redesenhar) também criam um post só", async () => {
    let release!: (v: unknown) => void;
    await open({ post: () => new Promise((r) => (release = r)) as never });
    await type("Texto da publicação", "oi");
    const button = screen.getByLabelText("Publicar");
    // Sem esperar entre os toques: o segundo chega antes de o botão ser redesenhado como desabilitado.
    await act(async () => {
      void fireEvent.press(button);
      void fireEvent.press(button);
    });
    expect(posts()).toHaveLength(1);
    await act(async () => release(created()));
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalledTimes(1));
  });

  test.each([
    [429, "Limite de 30 publicacoes em 24 horas. Tente mais tarde.", "Limite de 30 publicacoes em 24 horas. Tente mais tarde."],
    [403, "Seu perfil e privado: mude a visibilidade do perfil para publicar", "Seu perfil e privado: mude a visibilidade do perfil para publicar"],
  ])("erro %s mostra a mensagem do servidor em alerta e mantém o formulário", async (status, server, shown) => {
    await open({ post: () => new ApiError(status, server) });
    await type("Texto da publicação", "meu texto");
    await fireEvent.press(publish());
    const alert = await screen.findByText(shown);
    expect(alert.props.accessibilityRole).toBe("alert");
    expect(screen.getByLabelText("Texto da publicação").props.value).toBe("meu texto");
    expect(mockRouter.back).not.toHaveBeenCalled();
    // o botão volta a funcionar para tentar de novo
    expect(isDisabled(publish())).toBe(false);
  });

  test("422 do servidor vira mensagem em português acentuada, nunca o texto cru", async () => {
    await open({ post: () => new ApiError(422, "A rotina precisa de ao menos uma imagem") });
    await type("Texto da publicação", "x");
    await fireEvent.press(publish());
    expect(await screen.findByText("A rotina precisa de ao menos uma imagem.")).toBeTruthy();
    expect(screen.queryByText("A rotina precisa de ao menos uma imagem")).toBeNull();
  });

  test("422 desconhecido cai numa mensagem genérica em português", async () => {
    await open({ post: () => new ApiError(422, "Erro 422") });
    await type("Texto da publicação", "x");
    await fireEvent.press(publish());
    expect(await screen.findByText("Confira os dados e tente de novo.")).toBeTruthy();
  });

  test("imagem inválida na publicação (422) mostra a mensagem de imagem", async () => {
    await open({ post: () => new ApiError(422, "Imagem invalida") });
    await type("Texto da publicação", "x");
    await fireEvent.press(publish());
    expect(await screen.findByText("Imagem inválida. Use PNG, JPEG ou WebP.")).toBeTruthy();
  });

  test("404 e 409 explicam o anexo, a matéria ou o assunto", async () => {
    await open({ post: () => new ApiError(409, "Um dos arquivos ja esta em uso") });
    await type("Texto da publicação", "x");
    await fireEvent.press(publish());
    expect(await screen.findByText("Um dos anexos já está em uso em outra publicação. Remova-o e anexe de novo.")).toBeTruthy();
  });

  test("sem rede mostra a mensagem de conexão e mantém o texto", async () => {
    await open({ post: () => new ApiError(0, "Sem conexão com o servidor", true) });
    await type("Texto da publicação", "x");
    await fireEvent.press(publish());
    expect(await screen.findByText("Sem conexão com a internet. Verifique e tente de novo.")).toBeTruthy();
    expect(screen.getByLabelText("Texto da publicação").props.value).toBe("x");
  });

  test("a mensagem de erro some ao editar o formulário", async () => {
    await open({ post: () => new ApiError(429, "Muitas requisicoes") });
    await type("Texto da publicação", "x");
    await fireEvent.press(publish());
    await screen.findByText("Muitas requisicoes");
    await type("Texto da publicação", "xy");
    expect(screen.queryByText("Muitas requisicoes")).toBeNull();
  });
});

describe("Nova publicação: idempotência", () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const failOnce = () => {
    let calls = 0;
    return () => (++calls === 1 ? new ApiError(0, "Sem conexão com o servidor", true) : created());
  };

  test("tentar de novo sem mudar nada repete o mesmo client_id", async () => {
    await open({ post: failOnce() });
    await type("Texto da publicação", "oi");
    await fireEvent.press(publish());
    await screen.findByText(/Sem conexão com a internet/);
    await fireEvent.press(publish());
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalledTimes(1));
    expect(sentPosts()).toHaveLength(2);
    expect(sentPosts()[0].client_id).toMatch(UUID);
    expect(sentPosts()[1]).toEqual(sentPosts()[0]);
  });

  test("editar depois da falha é outra publicação: client_id novo (senão a edição se perderia)", async () => {
    await open({ post: failOnce() });
    await type("Texto da publicação", "oi");
    await fireEvent.press(publish());
    await screen.findByText(/Sem conexão com a internet/);
    await type("Texto da publicação", "oi, pessoal");
    await fireEvent.press(publish());
    await waitFor(() => expect(sentPosts()).toHaveLength(2));
    expect(sentPosts()[1].client_id).toMatch(UUID);
    expect(sentPosts()[1].client_id).not.toBe(sentPosts()[0].client_id);
  });
});

// --- teto de arquivos sem uso e limpeza no servidor --------------------------------------------

describe("Nova publicação: arquivos sem uso", () => {
  test("429 do teto de arquivos não usados diz que esperar não resolve e como liberar espaço", async () => {
    await open({
      uploads: [new ApiError(429, "Muitos arquivos enviados e ainda nao usados. Use-os em um material antes.")],
    });
    await attach(pickImage, image("x.jpg"));
    expect(await screen.findByText(/Esperar não resolve: remova anexos desta publicação para liberar espaço/)).toBeTruthy();
    expect(screen.queryByText(/Aguarde e tente de novo/)).toBeNull();
  });

  test("429 do limite por IP continua pedindo para aguardar", async () => {
    await open({ uploads: [new ApiError(429, "Muitas requisicoes. Tente novamente em instantes.")] });
    await attach(pickImage, image("x.jpg"));
    expect(await screen.findByText(/Aguarde e tente de novo/)).toBeTruthy();
    expect(screen.queryByText(/Esperar não resolve/)).toBeNull();
  });

  test("remover um anexo enviado apaga o arquivo no servidor com o id certo", async () => {
    await open();
    await attach(pickImage, image("um.jpg"));
    await attach(pickImage, image("dois.jpg"));
    await waitFor(() => expect(screen.getAllByText("Enviado")).toHaveLength(2));
    await press("Remover anexo um.jpg");
    await waitFor(() => expect(deletes()).toEqual(["/files/f1"]));
    expect(screen.queryByText("um.jpg")).toBeNull();
  });

  test("remover um anexo que falhou ou ainda está enviando não chama DELETE na hora", async () => {
    await open({ uploads: [new ApiError(500, "Erro 500")] });
    await attach(pickImage, image("ruim.jpg"));
    await screen.findByText(/Falhou/);
    await press("Remover anexo ruim.jpg");
    expect(deletes()).toEqual([]);
  });

  test("anexo removido durante o envio é apagado quando o envio termina", async () => {
    let release!: (v: unknown) => void;
    await open({ uploads: [new Promise((r) => (release = r))] });
    await attach(pickImage, image("lenta.jpg"));
    await screen.findByText("Enviando…");
    await press("Remover anexo lenta.jpg");
    expect(deletes()).toEqual([]);
    await act(async () => release({ id: "lenta", mime: "image/jpeg", size_bytes: 1 }));
    await waitFor(() => expect(deletes()).toEqual(["/files/lenta"]));
  });

  test("cancelar o rascunho apaga cada anexo enviado e volta", async () => {
    await open();
    await attach(pickImage, image("um.jpg"));
    await attach(pickPdf, pdf("dois.pdf"));
    await waitFor(() => expect(screen.getAllByText("Enviado")).toHaveLength(2));
    await press("Cancelar");
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(deletes().sort()).toEqual(["/files/f1", "/files/f2"]));
  });

  test("cancelar sem anexos não chama DELETE", async () => {
    await open();
    await press("Cancelar");
    expect(deletes()).toEqual([]);
  });

  test("falha do DELETE não quebra a tela nem mostra erro", async () => {
    await open({ deleteError: new ApiError(409, "Arquivo em uso") });
    await type("Texto da publicação", "oi");
    await attach(pickImage, image("um.jpg"));
    await waitFor(() => expect(screen.getByText("Enviado")).toBeTruthy());
    await press("Remover anexo um.jpg");
    await waitFor(() => expect(deletes()).toHaveLength(1));
    expect(screen.queryByText("um.jpg")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(isDisabled(publish())).toBe(false);
  });

  test("falha do DELETE ao cancelar ainda volta ao feed", async () => {
    await open({ deleteError: new ApiError(0, "Sem conexão com o servidor", true) });
    await attach(pickImage, image("um.jpg"));
    await waitFor(() => expect(screen.getByText("Enviado")).toBeTruthy());
    await press("Cancelar");
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
  });

  test("publicação que falha NÃO apaga os arquivos (a nova tentativa os reaproveita)", async () => {
    let attempt = 0;
    await open({ post: () => (attempt++ === 0 ? new ApiError(429, "Limite") : created()) });
    await attach(pickImage, image("um.jpg"));
    await waitFor(() => expect(screen.getByText("Enviado")).toBeTruthy());
    await fireEvent.press(publish());
    await screen.findByText("Limite");
    expect(deletes()).toEqual([]);
    await fireEvent.press(publish());
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1].attachment_file_ids).toEqual(["f1"]);
    expect(deletes()).toEqual([]);
  });

  test("publicar com sucesso não apaga os anexos", async () => {
    await open();
    await attach(pickImage, image("um.jpg"));
    await waitFor(() => expect(screen.getByText("Enviado")).toBeTruthy());
    await fireEvent.press(publish());
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalledTimes(1));
    expect(deletes()).toEqual([]);
  });
});

// --- tema -------------------------------------------------------------------------------------

test("renderiza no tema escuro com questão e anexo", async () => {
  serve();
  await renderScreen(<NovoScreen />, { scheme: "dark" });
  await screen.findByLabelText("Publicar");
  await kind("Questão");
  expect(screen.getByLabelText("Enunciado")).toBeTruthy();
});
