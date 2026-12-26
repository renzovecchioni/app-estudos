import { act, fireEvent, screen } from "@testing-library/react-native";
import { Linking, StyleSheet } from "react-native";

import { ApiError, api } from "@/api/client";
import SubjectScreen from "@/app/(tabs)/aprender/[subjectId]/index";
import { MaterialsSection } from "@/features/aprender/MaterialsSection";
import * as upload from "@/lib/upload";
import { darkColors, lightColors } from "@/ui/theme";
import * as WebBrowser from "expo-web-browser";

import { renderScreen } from "./helpers/render";

const mockParams = { subjectId: "s-fis" };
jest.mock("expo-router", () => ({
  useRouter: () => require("./helpers/render").router,
  useLocalSearchParams: () => mockParams,
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

jest.mock("@/lib/upload", () => ({
  ...jest.requireActual("@/lib/upload"),
  pickPdf: jest.fn(),
  pickImage: jest.fn(),
}));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn() }));

const apiMock = api as jest.Mock;
const pickPdf = upload.pickPdf as jest.Mock;
const pickImage = upload.pickImage as jest.Mock;
const openBrowser = WebBrowser.openBrowserAsync as jest.Mock;

const material = (over: Record<string, unknown>) => ({
  id: "m1",
  subject_id: "s-fis",
  kind: "note",
  title: "Lei de Snell",
  body: "n1 sen θ1 = n2 sen θ2",
  url: null,
  file_id: null,
  created_at: "2026-03-10T15:00:00Z",
  ...over,
});
const card = { id: "f1", subject_id: "s-fis", front: "Índice de refração?", back: "c/v", created_at: "2026-03-10T15:00:00Z" };

let materials: unknown[];
let flashcards: unknown[];
let uploadedMime = "application/pdf";

const urls = () => apiMock.mock.calls.map(([p]) => String(p));
const calls = (method: string, prefix: string) =>
  apiMock.mock.calls.filter(([p, i]) => String(p).startsWith(prefix) && (i?.method ?? "GET") === method);

beforeEach(() => {
  apiMock.mockReset();
  pickPdf.mockReset();
  pickImage.mockReset();
  openBrowser.mockReset();
  process.env.EXPO_PUBLIC_API_URL = "http://api.test";
  materials = [
    material({}),
    material({ id: "m2", kind: "link", title: "Aula de ótica", body: null, url: "https://exemplo.com/otica" }),
    material({ id: "m3", kind: "pdf", title: "Apostila", body: null, file_id: "file-1" }),
  ];
  flashcards = [card];
  uploadedMime = "application/pdf";
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: Record<string, unknown> }) => {
    if (path === "/learn/subjects") return [];
    if (path.startsWith("/materials") && !init?.method) {
      const kind = new URL(`http://x${path}`).searchParams.get("kind");
      return kind ? (materials as { kind: string }[]).filter((m) => m.kind === kind) : materials;
    }
    if (path.startsWith("/flashcards") && !init?.method) return flashcards;
    if (path === "/files" && init?.method === "POST")
      return { id: "file-novo", mime: uploadedMime, size_bytes: 10 };
    if (path.startsWith("/files/") && path.endsWith("/link"))
      return { path: "/files/file-1/content?token=abc", expires_in: 300 };
    if (init?.method === "POST") return { id: "novo", ...init.body };
    if (init?.method === "DELETE") return undefined;
    throw new Error(`rota inesperada ${path}`);
  });
});

test("lista materiais e flashcards com o tipo em texto", async () => {
  await renderScreen(<MaterialsSection subjectId="s-fis" />);
  expect(await screen.findByText("Lei de Snell")).toBeTruthy();
  expect(screen.getByText("Aula de ótica")).toBeTruthy();
  expect(screen.getByText("Apostila")).toBeTruthy();
  expect(screen.getByText("Índice de refração?")).toBeTruthy();
  for (const label of ["Nota", "Link", "PDF", "Flashcard"]) expect(screen.getAllByText(label).length).toBeGreaterThan(0);
  expect(urls()).toContain("/materials?subject_id=s-fis");
});

test("a busca envia q só depois do debounce", async () => {
  jest.useFakeTimers();
  try {
    await renderScreen(<MaterialsSection subjectId="s-fis" />);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });
    await fireEvent.changeText(screen.getByLabelText("Buscar na biblioteca"), "snell");
    await act(async () => {
      await jest.advanceTimersByTimeAsync(299);
    });
    expect(urls().some((u) => u.includes("q=snell"))).toBe(false);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(2);
    });
    expect(urls().some((u) => u.includes("q=snell"))).toBe(true);
    expect(urls().some((u) => u.startsWith("/flashcards") && u.includes("q=snell"))).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});

test("o chip de tipo envia kind e esconde flashcards", async () => {
  await renderScreen(<MaterialsSection subjectId="s-fis" />);
  await screen.findByText("Lei de Snell");
  await fireEvent.press(screen.getByRole("button", { name: "Notas" }));
  await screen.findByText("Lei de Snell");
  expect(urls()).toContain("/materials?subject_id=s-fis&kind=note");
  expect(screen.queryByText("Aula de ótica")).toBeNull();
  expect(screen.queryByText("Índice de refração?")).toBeNull();
});

test("o chip Arquivos mostra só PDFs e imagens", async () => {
  await renderScreen(<MaterialsSection subjectId="s-fis" />);
  await screen.findByText("Lei de Snell");
  await fireEvent.press(screen.getByRole("button", { name: "Arquivos" }));
  expect(await screen.findByText("Apostila")).toBeTruthy();
  expect(screen.queryByText("Lei de Snell")).toBeNull();
  expect(screen.queryByText("Aula de ótica")).toBeNull();
});

test("o chip Flashcards mostra só os cartões", async () => {
  await renderScreen(<MaterialsSection subjectId="s-fis" />);
  await screen.findByText("Lei de Snell");
  await fireEvent.press(screen.getByRole("button", { name: "Flashcards" }));
  expect(await screen.findByText("Índice de refração?")).toBeTruthy();
  expect(screen.queryByText("Lei de Snell")).toBeNull();
});

test("criar nota chama POST /materials com o subject_id da rota", async () => {
  await renderScreen(<MaterialsSection subjectId="s-fis" />);
  await fireEvent.press(await screen.findByLabelText("Nova nota"));
  await fireEvent.changeText(screen.getByLabelText("Título da nota"), "  Resumo  ");
  await fireEvent.changeText(screen.getByLabelText("Texto da nota"), "Bayes");
  await fireEvent.press(screen.getByLabelText("Salvar nota"));
  await act(async () => {});
  const post = calls("POST", "/materials");
  expect(post).toHaveLength(1);
  expect(post[0][1].body).toEqual({ subject_id: "s-fis", kind: "note", title: "Resumo", body: "Bayes" });
  expect(screen.queryByLabelText("Título da nota")).toBeNull(); // formulário fecha
});

test("nota sem texto mostra erro local e não chama a API", async () => {
  await renderScreen(<MaterialsSection subjectId="s-fis" />);
  await fireEvent.press(await screen.findByLabelText("Nova nota"));
  await fireEvent.changeText(screen.getByLabelText("Título da nota"), "Só título");
  await fireEvent.press(screen.getByLabelText("Salvar nota"));
  expect(await screen.findByText("Preencha o título e o texto.")).toBeTruthy();
  expect(calls("POST", "/materials")).toHaveLength(0);
});

test("criar link chama POST /materials com kind link", async () => {
  await renderScreen(<MaterialsSection subjectId="s-fis" />);
  await fireEvent.press(await screen.findByLabelText("Novo link"));
  await fireEvent.changeText(screen.getByLabelText("Título do link"), "Vídeo");
  await fireEvent.changeText(screen.getByLabelText("Endereço do link"), "https://exemplo.com/v");
  await fireEvent.press(screen.getByLabelText("Salvar link"));
  await act(async () => {});
  expect(calls("POST", "/materials")[0][1].body).toEqual({
    subject_id: "s-fis",
    kind: "link",
    title: "Vídeo",
    url: "https://exemplo.com/v",
  });
});

test.each(["javascript:alert(1)", "exemplo.com", "ftp://x.com", "   "])(
  "link com endereço %p mostra erro local e não chama a API",
  async (url) => {
    await renderScreen(<MaterialsSection subjectId="s-fis" />);
    await fireEvent.press(await screen.findByLabelText("Novo link"));
    await fireEvent.changeText(screen.getByLabelText("Título do link"), "X");
    await fireEvent.changeText(screen.getByLabelText("Endereço do link"), url);
    await fireEvent.press(screen.getByLabelText("Salvar link"));
    expect(
      await screen.findByText("Use um endereço que comece com http:// ou https://."),
    ).toBeTruthy();
    expect(calls("POST", "/materials")).toHaveLength(0);
  },
);

test("criar flashcard chama POST /flashcards", async () => {
  await renderScreen(<MaterialsSection subjectId="s-fis" />);
  await fireEvent.press(await screen.findByLabelText("Novo flashcard"));
  await fireEvent.changeText(screen.getByLabelText("Frente"), "P(A|B)?");
  await fireEvent.changeText(screen.getByLabelText("Verso"), "P(A∩B)/P(B)");
  await fireEvent.press(screen.getByLabelText("Salvar flashcard"));
  await act(async () => {});
  expect(calls("POST", "/flashcards")[0][1].body).toEqual({
    subject_id: "s-fis",
    front: "P(A|B)?",
    back: "P(A∩B)/P(B)",
  });
});

test("flashcard sem verso mostra erro local", async () => {
  await renderScreen(<MaterialsSection subjectId="s-fis" />);
  await fireEvent.press(await screen.findByLabelText("Novo flashcard"));
  await fireEvent.changeText(screen.getByLabelText("Frente"), "Só frente");
  await fireEvent.press(screen.getByLabelText("Salvar flashcard"));
  expect(await screen.findByText("Preencha a frente e o verso.")).toBeTruthy();
  expect(calls("POST", "/flashcards")).toHaveLength(0);
});

test("erro do servidor ao criar vira mensagem e mantém o formulário", async () => {
  await renderScreen(<MaterialsSection subjectId="s-fis" />);
  await fireEvent.press(await screen.findByLabelText("Nova nota"));
  await fireEvent.changeText(screen.getByLabelText("Título da nota"), "T");
  await fireEvent.changeText(screen.getByLabelText("Texto da nota"), "B");
  apiMock.mockImplementation(async (path: string, init?: { method?: string }) => {
    if (init?.method === "POST") throw new ApiError(0, "Sem conexão", true);
    return [];
  });
  await fireEvent.press(screen.getByLabelText("Salvar nota"));
  expect(await screen.findByText("Não foi possível salvar. Tente de novo.")).toBeTruthy();
  expect(screen.getByLabelText("Título da nota")).toBeTruthy();
});

test("remover exige o segundo toque e então chama DELETE", async () => {
  await renderScreen(<MaterialsSection subjectId="s-fis" />);
  await fireEvent.press(await screen.findByLabelText("Remover Lei de Snell"));
  expect(calls("DELETE", "/materials/")).toHaveLength(0);
  await fireEvent.press(screen.getByLabelText("Confirmar remoção de Lei de Snell"));
  await act(async () => {});
  expect(calls("DELETE", "/materials/m1")).toHaveLength(1);
});

test("remover flashcard chama DELETE /flashcards", async () => {
  await renderScreen(<MaterialsSection subjectId="s-fis" />);
  await fireEvent.press(await screen.findByLabelText("Remover Índice de refração?"));
  await fireEvent.press(screen.getByLabelText("Confirmar remoção de Índice de refração?"));
  await act(async () => {});
  expect(calls("DELETE", "/flashcards/f1")).toHaveLength(1);
});

test("link abre com Linking.openURL", async () => {
  const open = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined as never);
  await renderScreen(<MaterialsSection subjectId="s-fis" />);
  await fireEvent.press(await screen.findByLabelText("Abrir Aula de ótica"));
  expect(open).toHaveBeenCalledWith("https://exemplo.com/otica");
  open.mockRestore();
});

test("biblioteca vazia mostra a mensagem de vazio", async () => {
  materials = [];
  flashcards = [];
  await renderScreen(<MaterialsSection subjectId="s-fis" />);
  expect(await screen.findByText("Sua biblioteca desta matéria está vazia.")).toBeTruthy();
});

test("filtro sem resultado mostra nada encontrado", async () => {
  materials = [];
  flashcards = [];
  await renderScreen(<MaterialsSection subjectId="s-fis" />);
  await screen.findByText("Sua biblioteca desta matéria está vazia.");
  await fireEvent.press(screen.getByRole("button", { name: "Links" }));
  expect(await screen.findByText("Nada encontrado para a busca.")).toBeTruthy();
});

test("erro da API mostra tentar de novo", async () => {
  apiMock.mockRejectedValue(new ApiError(0, "Sem conexão", true));
  await renderScreen(<MaterialsSection subjectId="s-fis" />);
  expect((await screen.findAllByLabelText("Tentar de novo")).length).toBeGreaterThan(0);
});

test("Materiais aparece no seletor da matéria e abre a biblioteca", async () => {
  await renderScreen(<SubjectScreen />);
  await fireEvent.press(await screen.findByText("Materiais"));
  expect(await screen.findByText("Lei de Snell")).toBeTruthy();
});

test("renderiza no tema escuro", async () => {
  await renderScreen(<MaterialsSection subjectId="s-fis" />, { scheme: "dark" });
  expect(await screen.findByText("Lei de Snell")).toBeTruthy();
});

describe("arquivos", () => {
  const picked = { uri: "file:///tmp/a.pdf", name: "Apostila de ótica.pdf", mimeType: "application/pdf" };

  test("escolher PDF envia o arquivo e depois cria o material com o file_id", async () => {
    pickPdf.mockResolvedValue(picked);
    await renderScreen(<MaterialsSection subjectId="s-fis" />);
    await fireEvent.press(await screen.findByLabelText("Adicionar PDF"));
    await act(async () => {});
    const sent = calls("POST", "/files");
    expect(sent).toHaveLength(1);
    expect(sent[0][1].body).toBeInstanceOf(FormData);
    const created = calls("POST", "/materials");
    expect(created).toHaveLength(1);
    expect(created[0][1].body).toEqual({
      subject_id: "s-fis",
      kind: "pdf",
      title: "Apostila de ótica",
      file_id: "file-novo",
    });
    // a ordem importa: primeiro o arquivo, depois o material
    const order = apiMock.mock.calls.map(([p, i]) => `${i?.method ?? "GET"} ${p}`);
    expect(order.indexOf("POST /files")).toBeLessThan(order.indexOf("POST /materials"));
  });

  test("escolher imagem cria material do tipo image", async () => {
    uploadedMime = "image/png";
    pickImage.mockResolvedValue({ uri: "file:///f.png", name: "quadro.png", mimeType: "image/png" });
    await renderScreen(<MaterialsSection subjectId="s-fis" />);
    await fireEvent.press(await screen.findByLabelText("Adicionar imagem"));
    await act(async () => {});
    expect(calls("POST", "/materials")[0][1].body).toMatchObject({ kind: "image", title: "quadro" });
  });

  test("cancelar o seletor não chama a API", async () => {
    pickPdf.mockResolvedValue(null);
    await renderScreen(<MaterialsSection subjectId="s-fis" />);
    await fireEvent.press(await screen.findByLabelText("Adicionar PDF"));
    await act(async () => {});
    expect(calls("POST", "/files")).toHaveLength(0);
    expect(calls("POST", "/materials")).toHaveLength(0);
  });

  test.each([
    [413, "Arquivo maior que 10 MB."],
    [415, "Use PDF, PNG, JPEG ou WebP."],
  ])("erro %d no envio mostra a mensagem certa e não cria material", async (status, message) => {
    pickPdf.mockResolvedValue(picked);
    await renderScreen(<MaterialsSection subjectId="s-fis" />);
    await screen.findByText("Lei de Snell");
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/files") throw new ApiError(status, "x");
      return [];
    });
    await fireEvent.press(screen.getByLabelText("Adicionar PDF"));
    expect(await screen.findByText(message)).toBeTruthy();
    expect(calls("POST", "/materials")).toHaveLength(0);
  });

  test("tocar num arquivo pede o link e abre o navegador com a URL base + path", async () => {
    await renderScreen(<MaterialsSection subjectId="s-fis" />);
    await fireEvent.press(await screen.findByLabelText("Abrir Apostila"));
    await act(async () => {});
    expect(urls()).toContain("/files/file-1/link");
    expect(openBrowser).toHaveBeenCalledWith("http://api.test/files/file-1/content?token=abc");
  });

  test("falha ao abrir o arquivo mostra mensagem", async () => {
    await renderScreen(<MaterialsSection subjectId="s-fis" />);
    await screen.findByText("Apostila");
    apiMock.mockImplementation(async (path: string) => {
      if (path.endsWith("/link")) throw new ApiError(404, "Arquivo nao encontrado");
      return [];
    });
    await fireEvent.press(screen.getByLabelText("Abrir Apostila"));
    expect(await screen.findByText("Não foi possível abrir o arquivo. Tente de novo.")).toBeTruthy();
    expect(openBrowser).not.toHaveBeenCalled();
  });
});

describe("origem do material salvo de uma publicação", () => {
  const CONTEXT = `Resumo da aula de ótica. ${"Lei de Snell e refração. ".repeat(10)}`.trim();

  test("só o material vindo de um post mostra Salvo de @autor; o próprio continua sem rótulo", async () => {
    materials = [
      material({ id: "m1", title: "Minha nota", origin: "own", source_label: null }),
      material({ id: "m2", title: "Resumo da Bia", origin: "post", source_label: "@bia" }),
      material({ id: "m3", kind: "link", title: "Link próprio", body: null, url: "https://x.com/a", origin: "own" }),
    ];
    await renderScreen(<MaterialsSection subjectId="s-fis" />);
    expect(await screen.findByText("Resumo da Bia")).toBeTruthy();
    expect(screen.getAllByText(/^Salvo de /)).toHaveLength(1);
    expect(screen.getByText("Salvo de @bia")).toBeTruthy();
  });

  test("material sem o campo de origem (resposta antiga) não mostra rótulo", async () => {
    await renderScreen(<MaterialsSection subjectId="s-fis" />);
    expect(await screen.findByText("Lei de Snell")).toBeTruthy();
    expect(screen.queryByText(/Salvo de/)).toBeNull();
  });

  test("source_label é texto puro: o HTML aparece como está", async () => {
    materials = [
      material({ id: "m1", title: "Resumo", origin: "post", source_label: "@<b>bia</b><script>x()</script>" }),
    ];
    await renderScreen(<MaterialsSection subjectId="s-fis" />);
    expect(await screen.findByText("Salvo de @<b>bia</b><script>x()</script>")).toBeTruthy();
  });

  test("post sem @usuario na origem ainda diz que veio de uma publicação", async () => {
    materials = [material({ id: "m1", title: "Resumo", origin: "post", source_label: null })];
    await renderScreen(<MaterialsSection subjectId="s-fis" />);
    expect(await screen.findByText("Salvo de uma publicação")).toBeTruthy();
  });

  test("material vindo de mensagem de canal mostra de onde veio e o texto da mensagem", async () => {
    materials = [
      material({ id: "m1", title: "Nota do canal", origin: "message", source_label: null }),
      material({ id: "m2", kind: "pdf", title: "Lista", body: "Façam até sexta", file_id: "file-1", origin: "message", source_label: "@bia · #Geral" }),
    ];
    await renderScreen(<MaterialsSection subjectId="s-fis" />);
    expect(await screen.findByText("Salvo de uma mensagem")).toBeTruthy();
    expect(screen.getByText("Salvo de @bia · #Geral")).toBeTruthy();
    expect(screen.getByText("Texto da mensagem")).toBeTruthy();
  });

  test("PDF salvo de um post: o texto da publicação aparece inteiro, não cortado em 120 caracteres", async () => {
    materials = [
      material({ id: "m1", kind: "pdf", title: "Apostila da Bia", body: CONTEXT, file_id: "file-1", origin: "post", source_label: "@bia" }),
    ];
    await renderScreen(<MaterialsSection subjectId="s-fis" />);
    expect(await screen.findByText("Apostila da Bia")).toBeTruthy();
    expect(screen.getByText("Texto da publicação")).toBeTruthy();
    const body = screen.getByText(CONTEXT);
    expect(body.props.numberOfLines).toBe(3);
    expect(CONTEXT.length).toBeGreaterThan(120);
  });

  test("nota própria continua com o texto cortado em 120 caracteres", async () => {
    materials = [material({ id: "m1", title: "Nota longa", body: CONTEXT, origin: "own" })];
    await renderScreen(<MaterialsSection subjectId="s-fis" />);
    expect(await screen.findByText(`${CONTEXT.slice(0, 120)}…`)).toBeTruthy();
    expect(screen.queryByText("Texto da publicação")).toBeNull();
  });
});

test.each([
  ["claro", "light", lightColors],
  ["escuro", "dark", darkColors],
] as const)("a origem do material usa texto escuro sobre pastel (contraste testado em theme.test) no tema %s", async (_n, scheme, colors) => {
  materials = [material({ id: "m1", title: "Resumo", origin: "post", source_label: "@bia" })];
  await renderScreen(<MaterialsSection subjectId="s-fis" />, { scheme });
  const label = await screen.findByText("Salvo de @bia");
  expect(label).toHaveStyle({ color: colors.onPastel });
  // A etiqueta (View pastel) é o ancestral mais próximo do texto que tem cor de fundo.
  let box = label.parent;
  while (box && !StyleSheet.flatten(box.props.style)?.backgroundColor) box = box.parent;
  expect(StyleSheet.flatten(box!.props.style).backgroundColor).toBe(colors.pastel.blue);
});

describe("materiais de IA e tipos desconhecidos", () => {
  test("mapa mental, exercicios e nota de IA aparecem com tipo em texto e o selo Gerado por IA", async () => {
    materials = [
      material({ id: "a1", kind: "note", title: "Resposta salva", body: "Texto <b>puro</b>", origin: "ai", ai_generated: true, source_label: "Gerado por IA" }),
      material({ id: "a2", kind: "mindmap", title: "Mapa de óptica", body: '{"root":{"label":"Óptica","children":[]}}', origin: "ai", ai_generated: true }),
      material({ id: "a3", kind: "exercises", title: "Lista gerada", body: '{"items":[]}', origin: "ai", ai_generated: true }),
    ];
    flashcards = [];
    await renderScreen(<MaterialsSection subjectId="s-fis" />);
    expect(await screen.findByText("Resposta salva")).toBeTruthy();
    expect(screen.getByText("Mapa mental")).toBeTruthy();
    expect(screen.getByText("Exercícios")).toBeTruthy();
    expect(screen.getAllByLabelText("Gerado por IA")).toHaveLength(3);
    // Texto puro: o HTML do corpo aparece literal e o JSON estruturado nunca e despejado na tela.
    expect(screen.getByText("Texto <b>puro</b>")).toBeTruthy();
    expect(screen.queryByText(/"root"/)).toBeNull();
    expect(screen.queryByText(/"items"/)).toBeNull();
    // Origem "ai" nao vira o texto "Salvo de ...", que e so de post e mensagem.
    expect(screen.queryByText(/Salvo de/)).toBeNull();
  });

  test("tipo ou origem que o app ainda nao conhece nao quebra a lista", async () => {
    materials = [
      material({ id: "x1", kind: "hologram", title: "Futuro", body: null, origin: "alien" }),
      material({ id: "x2", kind: "note", title: "De gravação", origin: "recording", source_label: "Aula de 20/12", ai_generated: true }),
    ];
    flashcards = [];
    await renderScreen(<MaterialsSection subjectId="s-fis" />);
    expect(await screen.findByText("Futuro")).toBeTruthy();
    expect(screen.getByText("Material")).toBeTruthy(); // rotulo seguro
    expect(screen.getByText("De gravação")).toBeTruthy();
    expect(screen.getByText("Aula de 20/12")).toBeTruthy();
  });

  test("material comum (sem ai_generated) nao ganha selo de IA", async () => {
    await renderScreen(<MaterialsSection subjectId="s-fis" />);
    await screen.findByText("Lei de Snell");
    expect(screen.queryByLabelText("Gerado por IA")).toBeNull();
  });
});
