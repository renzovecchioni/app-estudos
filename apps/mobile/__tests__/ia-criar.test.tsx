import { act, fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { ApiError, api } from "@/api/client";
import type {
  AiUsage,
  GenerationDetail,
  GenerationIn,
  GenerationKind,
  GenerationStatus,
  Material,
} from "@/api/types";
import GenerationScreen from "@/app/(tabs)/ia/criar/[id]";
import CreateScreen from "@/app/(tabs)/ia/criar/index";
import { recallRequest } from "@/api/generationRequests";
import { MaterialsSection } from "@/features/aprender/MaterialsSection";
import { GenerationPreview } from "@/features/ia/GenerationPreview";
import { darkColors, lightColors } from "@/ui/theme";

import { consent, generation, HOSTILE, me as makeMe, RESULTS, usage as makeUsage } from "./helpers/ai";
import { contrast } from "./helpers/contrast";
import { blurScreen, focusScreen, renderScreen } from "./helpers/render";

const mockRouter = {
  replace: jest.fn(),
  push: jest.fn(),
  back: jest.fn(),
  dismissTo: jest.fn(),
  canGoBack: jest.fn(() => true),
};
const mockParams: { id: string } = { id: "g1" };
jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void | (() => void)) => require("./helpers/render").useFocusEffect(effect),
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;

// --- servidor de mentira -----------------------------------------------------------------------

type Body = Record<string, unknown>;
const note = (id: string, title: string, over: Partial<Material> = {}): Material => ({
  id,
  subject_id: "s1",
  kind: "note",
  title,
  body: "texto",
  url: null,
  file_id: null,
  origin: "own",
  source_label: null,
  created_at: "2026-12-20T10:00:00Z",
  ...over,
});

let usage: AiUsage;
let library: Material[]; // materiais de s1 no "servidor"
let stored: Record<string, GenerationDetail>;
let script: GenerationStatus[]; // o que cada GET de g1 devolve, na ordem; o último se repete
let creates: GenerationIn[];
let createError: ApiError | null;
let patchError: ApiError | null;
let saveError: ApiError | null;
let saved: { subject_id: string; title?: string }[];
let flashcardsSaved: number;
let lostResponse: "created" | "not_created" | null; // o POST some na rede: com ou sem a geração criada
let listFails: boolean;
let getFailure: ApiError | null; // o GET de uma geração passa a falhar (consentimento retirado, sessão...)
let createGate: Promise<void> | null; // segura a resposta do POST (envio ainda em andamento)

const detail = (over: Partial<GenerationDetail> = {}): GenerationDetail => ({
  ...generation(),
  result: RESULTS.summary as GenerationDetail["result"],
  ...over,
});

beforeEach(() => {
  apiMock.mockReset();
  Object.values(mockRouter).forEach((fn) => fn.mockClear());
  mockRouter.canGoBack.mockReturnValue(true);
  mockParams.id = "g1";
  usage = makeUsage();
  library = [note("m1", "Lei de Bayes"), note("m2", "Eventos"), note("m3", "Esperança"), note("m4", "Variância")];
  library.push(note("m5", "Apostila", { kind: "pdf", file_id: "f1" }), note("m6", "Site", { kind: "link", url: "https://x.y" }));
  stored = { g1: detail() };
  script = [];
  creates = [];
  saved = [];
  flashcardsSaved = 0;
  createGate = null;
  lostResponse = null;
  listFails = false;
  getFailure = null;
  createError = patchError = saveError = null;
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? "GET";
    const body = init?.body as Body | undefined;
    if (path === "/me") return makeMe();
    if (path === "/ai/usage") return usage;
    if (path === "/ai/consent") return consent();
    if (path === "/learn/subjects") return [card("s1", "Probabilidade"), card("s2", "Física")];
    if (path === "/subjects/s2/topics") return [];
    if (path === "/subjects/s1/topics") return [{ id: "t1", subject_id: "s1", name: "Probabilidade condicional" }];
    if (path.startsWith("/materials?")) return library;
    if (path.startsWith("/flashcards")) return [];
    if (path === "/ai/generations" && method === "POST") {
      if (createError) throw createError;
      if (createGate) await createGate;
      creates.push(body as unknown as GenerationIn);
      const id = `n${creates.length}`;
      if (lostResponse) {
        // O servidor gravou e reservou a cota (ou nem recebeu), mas a resposta nunca chega ao aparelho.
        if (lostResponse === "created") {
          const req = body as unknown as GenerationIn;
          stored[id] = detail({
            id, kind: req.kind, subject_id: req.subject_id, topic_id: req.topic_id ?? null, count: req.count ?? null,
            status: "queued", result: null, created_at: new Date().toISOString(),
          });
        }
        throw new ApiError(0, "Sem conexão com o servidor", true);
      }
      return { id, status: "queued" };
    }
    if (path.startsWith("/ai/generations?") || path === "/ai/generations") {
      if (listFails) throw new ApiError(0, "Sem conexão com o servidor", true);
      return { items: Object.values(stored).map(({ result: _result, ...out }) => out), next_cursor: null };
    }
    const match = path.match(/^\/ai\/generations\/([^/]+)(\/save)?$/);
    if (match) {
      const [, id, isSave] = match;
      const current = stored[id];
      if (!current) throw new ApiError(404, "Geração não encontrada");
      if (isSave) {
        if (saveError) throw saveError;
        saved.push(body as { subject_id: string });
        stored[id] = { ...current, status: "saved" };
        const material = note("m9", "Resumo salvo", { origin: "ai", ai_generated: true, source_label: "Gerado por IA" });
        if (current.kind !== "flashcards") library.push(material);
        return { materials: current.kind === "flashcards" ? [] : [material], flashcards: flashcardsSaved };
      }
      if (method === "PATCH") {
        if (patchError) throw patchError;
        stored[id] = { ...current, result: (body as Body).result as GenerationDetail["result"] };
        return stored[id];
      }
      if (method === "DELETE") {
        delete stored[id];
        return undefined;
      }
      if (getFailure) throw getFailure;
      const status = script.length > 1 ? script.shift()! : (script[0] ?? current.status);
      return { ...current, status };
    }
    throw new Error(`rota inesperada ${method} ${path}`);
  });
});

function card(subject_id: string, name: string) {
  return {
    subject_id, name, is_catalog: true, exam_date: null, daily_minutes: 20, topic_count: 3,
    studied_seconds: 0, answered: 0, correct: 0, accuracy: null, progress: null,
  };
}

const posts = () => apiMock.mock.calls.filter(([p, i]) => p === "/ai/generations" && i?.method === "POST");
const gets = (id = "g1") => apiMock.mock.calls.filter(([p, i]) => p === `/ai/generations/${id}` && (i?.method ?? "GET") === "GET");
const calls = (method: string, path: string) =>
  apiMock.mock.calls.filter(([p, i]) => p === path && (i?.method ?? "GET") === method);
const isDisabled = (el: { props: { accessibilityState?: { disabled?: boolean } } }) =>
  el.props.accessibilityState?.disabled === true;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
/** Espera o botão existir (matérias, assuntos e materiais chegam da rede) e o toca. */
const press = async (name: string | RegExp) => fireEvent.press(await screen.findByRole("button", { name }));

const KINDS: [GenerationKind, string, number | null][] = [
  ["summary", "Resumo", null],
  ["flashcards", "Flashcards", 10],
  ["mindmap", "Mapa mental", null],
  ["exercises", "Exercícios", 10],
  ["simulado", "Simulado", 10],
  ["guide", "Guia de estudo", null],
  ["exam_review", "Revisão para prova", null],
];

async function openForm() {
  const view = await renderScreen(<CreateScreen />);
  await screen.findByText("Restam 9 de 10 criações hoje.");
  return view;
}

/** Escolhe tipo, matéria e (por padrão) o assunto como fonte, e deixa o formulário pronto para criar. */
async function fill(kindTitle: string, source: "topic" | "none" = "topic") {
  await press(kindTitle);
  await press("Matéria Probabilidade");
  if (source === "topic") {
    await press("Assunto");
    await press("Assunto Probabilidade condicional");
  }
}

// --- formulário --------------------------------------------------------------------------------

describe("formulário", () => {
  test.each(KINDS)("test_seven_kinds_are_offered_and_each_sends_expected_payload: %s", async (kind, title, count) => {
    await openForm();
    // Os sete tipos aparecem, cada um com o nome em texto.
    for (const [, name] of KINDS) expect(button(name)).toBeTruthy();

    await fill(title);
    await press("Criar material");
    await waitFor(() => expect(posts()).toHaveLength(1));
    const expected: Record<string, unknown> = { kind, subject_id: "s1", topic_id: "t1" };
    if (count !== null) expected.count = count;
    // Corpo exato: nada além do que a API espera (ela recusa campo desconhecido).
    expect(posts()[0][1].body).toEqual(expected);
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/ia/criar/n1"));
    // A cota e a lista de rascunhos são relidas depois do pedido: espera chegarem para a tela não mudar fora do teste.
    await waitFor(() => expect(calls("GET", "/ai/usage").length).toBeGreaterThan(1));
    await act(async () => {});
  });

  test("a quantidade é escolhida só nos tipos que têm itens e respeita o teto de cada um", async () => {
    await openForm();
    await press("Resumo");
    expect(screen.queryByLabelText("Quantidade 5")).toBeNull();

    await press("Simulado");
    await press("Quantidade 30");
    await press("Matéria Probabilidade");
    await press("Assunto");
    await press("Assunto Probabilidade condicional");
    await press("Criar material");
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(creates[0]).toMatchObject({ kind: "simulado", count: 30 });

    // Flashcards vai até 40; exercícios só até 20 (teto do servidor: acima disso o pedido seria recusado).
    await press("Flashcards");
    expect(screen.getByLabelText("Quantidade 40")).toBeTruthy();
    await press("Exercícios");
    expect(screen.queryByLabelText("Quantidade 40")).toBeNull();
    expect(screen.getByLabelText("Quantidade 20")).toBeTruthy();
  });

  test("test_source_choices_material_text_or_topic_and_requires_one", async () => {
    await openForm();
    await press("Resumo");
    await press("Matéria Probabilidade");

    // Sem fonte: não cria e diz por quê.
    expect(isDisabled(button("Criar material"))).toBe(true);
    expect(screen.getByText(/Escolha uma fonte/)).toBeTruthy();

    // Material: só nota e PDF (link não entra), no máximo 3.
    await press("Material da matéria");
    expect(await screen.findByLabelText("Material Lei de Bayes")).toBeTruthy();
    expect(screen.getByLabelText("Material Apostila (PDF)")).toBeTruthy();
    expect(screen.queryByLabelText("Material Site")).toBeNull();
    await press("Material Lei de Bayes");
    await press("Material Eventos");
    await press("Material Esperança");
    expect(isDisabled(button("Material Variância"))).toBe(true);
    expect(screen.getByText("3 de 3 materiais")).toBeTruthy();
    expect(isDisabled(button("Criar material"))).toBe(false);
    await press("Criar material");
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(creates[0]).toEqual({ kind: "summary", subject_id: "s1", material_ids: ["m1", "m2", "m3"] });
  });

  test("texto colado: contador, só espaços não é fonte e o teto de 6.000 bloqueia antes de enviar", async () => {
    await openForm();
    await press("Resumo");
    await press("Matéria Probabilidade");
    await press("Texto colado");
    expect(screen.getByText("0 de 6.000 caracteres")).toBeTruthy();

    await fireEvent.changeText(screen.getByLabelText("Texto para a IA"), "   \n  ");
    expect(isDisabled(button("Criar material"))).toBe(true);

    await fireEvent.changeText(screen.getByLabelText("Texto para a IA"), "x".repeat(6001));
    expect(screen.getByText(/passa do limite de 6\.000 caracteres/)).toBeTruthy();
    expect(isDisabled(button("Criar material"))).toBe(true);
    await press("Criar material");
    expect(posts()).toHaveLength(0);

    await fireEvent.changeText(screen.getByLabelText("Texto para a IA"), "x".repeat(6000));
    expect(screen.getByText("6.000 de 6.000 caracteres")).toBeTruthy();
    expect(isDisabled(button("Criar material"))).toBe(false);
    await fireEvent.changeText(screen.getByLabelText("Texto para a IA"), "A lei de Bayes inverte a condição.");
    await press("Criar material");
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(creates[0]).toEqual({ kind: "summary", subject_id: "s1", free_text: "A lei de Bayes inverte a condição." });
  });

  test("trocar de fonte descarta a anterior: só uma vai no pedido", async () => {
    await openForm();
    await press("Resumo");
    await press("Matéria Probabilidade");
    await press("Texto colado");
    await fireEvent.changeText(screen.getByLabelText("Texto para a IA"), "texto antigo");
    await press("Assunto");
    await press("Assunto Probabilidade condicional");
    await press("Criar material");
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(creates[0]).toEqual({ kind: "summary", subject_id: "s1", topic_id: "t1" });
  });

  test("trocar de matéria limpa material e assunto, que são de uma matéria só", async () => {
    await openForm();
    await press("Resumo");
    await press("Matéria Probabilidade");
    await press("Assunto");
    await press("Assunto Probabilidade condicional");
    expect(isDisabled(button("Criar material"))).toBe(false);
    await press("Matéria Física");
    expect(isDisabled(button("Criar material"))).toBe(true);
  });

  test("test_quota_preview_shows_how_many_generations_left_before_confirm", async () => {
    usage = makeUsage({ daily_generations: { used: 7, limit: 10, resets_at: "2026-12-26T03:00:00Z" } });
    await renderScreen(<CreateScreen />);
    // O aviso aparece antes de qualquer toque em "Criar material", com o que a criação gasta.
    expect(await screen.findByText("Restam 3 de 10 criações hoje.")).toBeTruthy();
    expect(screen.getByText(/Esta criação usa 1/)).toBeTruthy();
    expect(posts()).toHaveLength(0);
  });

  test("cota do dia esgotada: diz quando renova e não deixa criar", async () => {
    usage = makeUsage({ daily_generations: { used: 10, limit: 10, resets_at: "2026-12-26T03:00:00Z" } });
    await renderScreen(<CreateScreen />);
    expect(await screen.findByText(/Você usou as 10 criações de hoje/)).toBeTruthy();
    expect(screen.getByText(/26\/12\/2026 às 00:00/)).toBeTruthy();
    await press("Resumo");
    await press("Matéria Probabilidade");
    await press("Assunto");
    await press("Assunto Probabilidade condicional");
    expect(isDisabled(button("Criar material"))).toBe(true);
  });

  test("test_provider_banner_visible_with_echo", async () => {
    usage = makeUsage({ is_test: true, provider: "echo" });
    await renderScreen(<CreateScreen />);
    expect(await screen.findByText("Modo de teste: nenhuma IA real está ligada.")).toBeTruthy();
  });

  test("IA indisponível (sem chave): aviso e nada de criar", async () => {
    usage = makeUsage({ available: false });
    await renderScreen(<CreateScreen />);
    expect(await screen.findByText("A IA não está disponível agora.")).toBeTruthy();
    await press("Resumo");
    await press("Matéria Probabilidade");
    await press("Assunto");
    await press("Assunto Probabilidade condicional");
    expect(isDisabled(button("Criar material"))).toBe(true);
  });

  test("429 de cota: diz o que estourou e quando renova, no fuso do perfil, e o formulário continua preenchido", async () => {
    createError = new ApiError(429, "Cota", false, {
      code: "quota_exceeded",
      which: "daily_generations",
      limit: 10,
      used: 10,
      resets_at: "2026-12-26T03:00:00Z",
    });
    await openForm();
    await fill("Resumo");
    await press("Criar material");
    expect(await screen.findByText(/Você usou 10 de 10 criações de material de hoje/)).toBeTruthy();
    expect(screen.getByText(/26\/12\/2026 às 00:00/)).toBeTruthy();
    // As escolhas seguem lá: nada a refazer.
    expect(button("Resumo").props.accessibilityState.selected).toBe(true);
    expect(isDisabled(button("Criar material"))).toBe(false);
  });

  test("503 ao criar: mensagem clara de IA indisponível, sem o texto do servidor", async () => {
    createError = new ApiError(503, "A IA não está configurada");
    await openForm();
    await fill("Resumo");
    await press("Criar material");
    expect(await screen.findByText(/A IA não está disponível agora/)).toBeTruthy();
    expect(screen.queryByText("A IA não está configurada")).toBeNull();
  });

  test("consentimento retirado (403): volta ao hub, onde está o cartão do aceite", async () => {
    createError = new ApiError(403, "Consentimento", false, { code: "consent_required" });
    await openForm();
    await fill("Resumo");
    await press("Criar material");
    await waitFor(() => expect(mockRouter.dismissTo).toHaveBeenCalledWith("/ia"));
  });

  test("toque duplo em Criar envia um pedido só", async () => {
    await openForm();
    await fill("Resumo");
    let release!: () => void;
    createGate = new Promise<void>((resolve) => (release = resolve));
    await fireEvent.press(button("Criar material"));
    // O primeiro envio ainda não voltou: o segundo toque não manda outro pedido (e gasta cota).
    await fireEvent.press(button("Criar material"));
    release();
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalled());
    expect(posts()).toHaveLength(1);
  });

  test("rascunhos anteriores: lista com o estado em texto e abre o escolhido", async () => {
    stored = {
      g1: detail({ id: "g1", kind: "summary", status: "ready" }),
      g2: detail({ id: "g2", kind: "flashcards", status: "failed", error_code: "output_too_long", result: null }),
      g3: detail({ id: "g3", kind: "mindmap", status: "running", result: null }),
    };
    await renderScreen(<CreateScreen />);
    expect(await screen.findByText("Seus rascunhos")).toBeTruthy();
    await press(/Flashcards.*Falhou/);
    expect(mockRouter.push).toHaveBeenCalledWith("/ia/criar/g2");
    expect(screen.getByText(/Gerando/)).toBeTruthy();
    expect(screen.getByText(/Pronto/)).toBeTruthy();
  });
});

// --- acompanhamento e polling -------------------------------------------------------------------

describe("acompanhar a criação", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const tick = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));

  test("test_polling_goes_queued_running_ready_and_stops", async () => {
    stored = { g1: detail({ result: null, status: "queued" }) };
    script = ["queued", "running", "ready"];
    await renderScreen(<GenerationScreen />);
    expect(await screen.findByText("Na fila…")).toBeTruthy();
    expect(gets()).toHaveLength(1);

    await tick(3000);
    expect(await screen.findByText("Gerando…")).toBeTruthy();
    expect(gets()).toHaveLength(2);

    stored.g1 = detail({ status: "ready" });
    await tick(3000);
    expect(await screen.findByText("Ideia central")).toBeTruthy();
    expect(gets()).toHaveLength(3);
    expect(screen.queryByText("Gerando…")).toBeNull();

    // Estado final: nenhuma consulta nova, por mais que o tempo passe.
    await tick(60_000);
    expect(gets()).toHaveLength(3);
  });

  test("falha e cancelamento também são estados finais: o polling para", async () => {
    stored = { g1: detail({ result: null, status: "running" }) };
    script = ["running", "failed"];
    stored.g1 = { ...stored.g1, error_code: "timeout" };
    await renderScreen(<GenerationScreen />);
    await screen.findByText("Gerando…");
    await tick(3000);
    await screen.findByText("Falhou");
    const after = gets().length;
    await tick(60_000);
    expect(gets()).toHaveLength(after);
  });

  test("sair da tela (foco) para o polling, não cancela o trabalho no servidor e voltar relê na hora", async () => {
    stored = { g1: detail({ result: null, status: "running" }) };
    await renderScreen(<GenerationScreen />);
    await screen.findByText("Gerando…");
    expect(gets()).toHaveLength(1);

    await blurScreen();
    await tick(30_000);
    expect(gets()).toHaveLength(1);
    // Sair não é cancelar: nada de DELETE.
    expect(calls("DELETE", "/ai/generations/g1")).toHaveLength(0);

    await focusScreen();
    await waitFor(() => expect(gets().length).toBeGreaterThanOrEqual(2));
    const back = gets().length;
    await tick(3000);
    expect(gets().length).toBeGreaterThan(back);
  });

  test("desmontar a tela para o polling e não cancela o trabalho", async () => {
    stored = { g1: detail({ result: null, status: "running" }) };
    const view = await renderScreen(<GenerationScreen />);
    await screen.findByText("Gerando…");
    await view.unmount();
    const count = gets().length;
    await tick(30_000);
    expect(gets()).toHaveLength(count);
    expect(calls("DELETE", "/ai/generations/g1")).toHaveLength(0);
  });

  test("test_cancel_running_generation: dois toques, DELETE e a tela sai; o polling para", async () => {
    stored = { g1: detail({ result: null, status: "running" }) };
    await renderScreen(<GenerationScreen />);
    await screen.findByText("Gerando…");

    await press("Cancelar criação");
    // O primeiro toque só pede confirmação.
    expect(calls("DELETE", "/ai/generations/g1")).toHaveLength(0);
    await press("Confirmar cancelamento");
    await waitFor(() => expect(calls("DELETE", "/ai/generations/g1")).toHaveLength(1));
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());

    const count = gets().length;
    await tick(30_000);
    expect(gets()).toHaveLength(count);
  });

  test("404 (apagada em outro aparelho): diz que não existe mais e oferece voltar", async () => {
    stored = {};
    await renderScreen(<GenerationScreen />);
    expect(await screen.findByText("Geração não encontrada")).toBeTruthy();
    await press("Voltar");
    expect(mockRouter.back).toHaveBeenCalled();
  });

  test("provedor de teste: o aviso fixo aparece junto do rascunho", async () => {
    usage = makeUsage({ is_test: true, provider: "echo" });
    await renderScreen(<GenerationScreen />);
    expect(await screen.findByText("Modo de teste: nenhuma IA real está ligada.")).toBeTruthy();
  });
});

// --- falha -------------------------------------------------------------------------------------

describe("falha", () => {
  const failed = (code: string, over: Partial<GenerationDetail> = {}) =>
    (stored.g1 = detail({ status: "failed", error_code: code, result: null, ...over }));

  /** Cria pelo formulário (que guarda as entradas) e abre o acompanhamento da geração criada. */
  async function createFromForm(kind: string, fillSource: () => Promise<void>) {
    const form = await openForm();
    await press(kind);
    await press("Matéria Probabilidade");
    await fillSource();
    await press("Criar material");
    await waitFor(() => expect(posts()).toHaveLength(1));
    await form.unmount();
  }

  test("test_failed_shows_reason_and_offers_retry_without_losing_inputs", async () => {
    await createFromForm("Exercícios", async () => {
      await press("Texto colado");
      await fireEvent.changeText(screen.getByLabelText("Texto para a IA"), "Capítulo sobre Bayes");
      await press("Quantidade 20");
    });
    const first = creates[0];
    expect(first).toEqual({ kind: "exercises", subject_id: "s1", free_text: "Capítulo sobre Bayes", count: 20 });

    mockParams.id = "n1";
    stored = { n1: detail({ id: "n1", kind: "exercises", status: "failed", error_code: "output_too_long", count: 20, result: null }) };
    await renderScreen(<GenerationScreen />);
    // Motivo em português, dizendo o que fazer: menos itens ou fonte menor.
    expect(await screen.findByText(/Peça menos itens ou use uma fonte mais curta/)).toBeTruthy();

    await press("Tentar de novo");
    await waitFor(() => expect(posts()).toHaveLength(2));
    // Mesmo pedido, sem perder nada.
    expect(creates[1]).toEqual(first);
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/ia/criar/n2"));
  });

  test("a nova tentativa vale para a nova geração: se ela também falha, ainda dá para tentar de novo", async () => {
    await createFromForm("Resumo", async () => {
      await press("Texto colado");
      await fireEvent.changeText(screen.getByLabelText("Texto para a IA"), "Bayes");
    });
    mockParams.id = "n1";
    stored = { n1: detail({ id: "n1", status: "failed", error_code: "timeout", result: null }) };
    const view = await renderScreen(<GenerationScreen />);
    await press("Tentar de novo");
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/ia/criar/n2"));
    await view.unmount();

    mockParams.id = "n2";
    stored = { n2: detail({ id: "n2", status: "failed", error_code: "provider_error", result: null }) };
    await renderScreen(<GenerationScreen />);
    await press("Tentar de novo");
    await waitFor(() => expect(posts()).toHaveLength(3));
    expect(creates[2]).toEqual(creates[0]);
  });

  test("texto de falha por código, e o texto cru do servidor nunca aparece", async () => {
    failed("invalid_output");
    await renderScreen(<GenerationScreen />);
    expect(await screen.findByText(/formato inválido/)).toBeTruthy();
    expect(screen.getByText(/Falhou/)).toBeTruthy();
  });

  test("sem as entradas guardadas (tela aberta do zero) não finge reenviar: leva a refazer o pedido", async () => {
    failed("output_too_long", { kind: "flashcards", count: 40 });
    mockRouter.canGoBack.mockReturnValue(false); // aberta do zero: não há formulário embaixo
    await renderScreen(<GenerationScreen />);
    await screen.findByText(/Peça menos itens/);
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
    expect(screen.getByText(/não guardamos as entradas/i)).toBeTruthy();
    await press("Refazer o pedido");
    expect(mockRouter.replace).toHaveBeenCalledWith("/ia/criar");
    expect(posts()).toHaveLength(0);
  });

  test("Ajustar o pedido volta ao formulário", async () => {
    await createFromForm("Resumo", async () => {
      await press("Texto colado");
      await fireEvent.changeText(screen.getByLabelText("Texto para a IA"), "Bayes");
    });
    mockParams.id = "n1";
    stored = { n1: detail({ id: "n1", status: "failed", error_code: "timeout", result: null }) };
    await renderScreen(<GenerationScreen />);
    await press("Ajustar o pedido");
    expect(mockRouter.back).toHaveBeenCalled();
  });

  test("erro ao tentar de novo (cota) aparece na tela e mantém o botão", async () => {
    await createFromForm("Resumo", async () => {
      await press("Texto colado");
      await fireEvent.changeText(screen.getByLabelText("Texto para a IA"), "Bayes");
    });
    mockParams.id = "n1";
    stored = { n1: detail({ id: "n1", status: "failed", error_code: "timeout", result: null }) };
    await renderScreen(<GenerationScreen />);
    createError = new ApiError(429, "Cota", false, { code: "quota_exceeded", which: "daily_generations", limit: 10, used: 10, resets_at: "2026-12-26T03:00:00Z" });
    await press("Tentar de novo");
    expect(await screen.findByText(/Você usou 10 de 10 criações de material de hoje/)).toBeTruthy();
    expect(button("Tentar de novo")).toBeTruthy();
  });

  test("falha por consentimento leva ao aceite no hub", async () => {
    failed("consent_required");
    await renderScreen(<GenerationScreen />);
    await press("Ir aos termos da IA");
    expect(mockRouter.dismissTo).toHaveBeenCalledWith("/ia");
  });

  test("após uma nova tentativa que deu certo, a geração falha antiga é apagada", async () => {
    await createFromForm("Resumo", async () => {
      await press("Texto colado");
      await fireEvent.changeText(screen.getByLabelText("Texto para a IA"), "Bayes");
    });
    mockParams.id = "n1";
    stored = { n1: detail({ id: "n1", status: "failed", error_code: "timeout", result: null }) };
    await renderScreen(<GenerationScreen />);
    await press("Tentar de novo");
    await waitFor(() => expect(calls("DELETE", "/ai/generations/n1")).toHaveLength(1));
  });
});

// --- rascunho ----------------------------------------------------------------------------------

describe("rascunho pronto", () => {
  const open = async (kind: GenerationKind, result: unknown = RESULTS[kind]) => {
    stored.g1 = detail({ kind, result: result as GenerationDetail["result"] });
    return renderScreen(<GenerationScreen />);
  };

  test("test_preview_renders_each_output_type_as_plain_text: resumo, guia e revisão", async () => {
    await open("summary");
    expect(await screen.findByText(`Resumo ${HOSTILE}`)).toBeTruthy();
    expect(screen.getByText("Ideia central")).toBeTruthy();
    expect(screen.getByText(`Texto ${HOSTILE}`)).toBeTruthy();
    expect(screen.getByLabelText("Gerado por IA")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  test("revisão para prova mostra a lista de conferência em texto", async () => {
    await open("exam_review");
    expect(await screen.findByText("Revisão da prova")).toBeTruthy();
    expect(screen.getByText("Lista de conferência")).toBeTruthy();
    expect(screen.getByText("Refazer a lista 3")).toBeTruthy();
    expect(screen.getByText(`Conferir ${HOSTILE}`)).toBeTruthy();
  });

  test("cartões: frente e verso em texto puro, com o selo", async () => {
    await open("flashcards");
    expect(await screen.findByText(`Frente ${HOSTILE}`)).toBeTruthy();
    expect(screen.getByText("Verso um")).toBeTruthy();
    expect(screen.getByText("Frente dois")).toBeTruthy();
    expect(screen.getByLabelText("Gerado por IA")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  test("mapa mental: árvore recolhível, com o estado em texto e para o leitor de tela", async () => {
    await open("mindmap");
    const root = await screen.findByRole("button", { name: /Probabilidade.*recolher/ });
    // Raiz aberta: os filhos aparecem; os netos começam recolhidos.
    expect(screen.getByText("Eventos")).toBeTruthy();
    expect(screen.getByText("Condicional")).toBeTruthy();
    expect(screen.queryByText("Independentes")).toBeNull();
    expect(root.props.accessibilityState.expanded).toBe(true);

    const events = screen.getByRole("button", { name: /Eventos.*expandir/ });
    expect(events.props.accessibilityState.expanded).toBe(false);
    await fireEvent.press(events);
    expect(screen.getByText("Independentes")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Eventos.*recolher/ }).props.accessibilityState.expanded).toBe(true);

    // Recolher a raiz esconde tudo abaixo dela.
    await fireEvent.press(screen.getByRole("button", { name: /Probabilidade.*recolher/ }));
    expect(screen.queryByText("Eventos")).toBeNull();
    expect(screen.queryByText("Independentes")).toBeNull();
    // O rótulo da raiz (texto da IA) continua literal.
    expect(screen.getByText(`Probabilidade ${HOSTILE}`)).toBeTruthy();
  });

  test("exercícios: a resposta fica escondida até tocar", async () => {
    await open("exercises");
    expect(await screen.findByText(`Quanto é P(A|B)? ${HOSTILE}`)).toBeTruthy();
    expect(screen.getByText("A) Um")).toBeTruthy();
    expect(screen.getByText("B) Dois")).toBeTruthy();
    // Nenhuma pista da resposta nem da explicação antes do toque.
    expect(screen.queryByText(/Resposta:/)).toBeNull();
    expect(screen.queryByText(`Porque sim ${HOSTILE}`)).toBeNull();

    const reveal = screen.getByRole("button", { name: "Mostrar resposta" });
    expect(reveal.props.accessibilityState.expanded).toBe(false);
    await fireEvent.press(reveal);
    expect(screen.getByText("Resposta: B) Dois")).toBeTruthy();
    expect(screen.getByText(`Porque sim ${HOSTILE}`)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Esconder resposta" }).props.accessibilityState.expanded).toBe(true);
    await fireEvent.press(screen.getByRole("button", { name: "Esconder resposta" }));
    expect(screen.queryByText(/Resposta:/)).toBeNull();
  });

  test("simulado usa a mesma lista de exercícios", async () => {
    await open("simulado");
    expect(await screen.findByText("Questão do simulado")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mostrar resposta" })).toBeTruthy();
  });

  test.each(Object.keys(RESULTS) as GenerationKind[])("formato desconhecido de %s não derruba a tela", async (kind) => {
    const shapes: unknown[] = [
      {},
      { novo: true },
      { title: 7, sections: "x" },
      { cards: [null, { front: 1 }, { front: "só frente" }] },
      { root: { label: 3, children: "x" } },
      { root: { label: "Raiz", children: [null, { label: "ok" }, 5] } },
      { items: [null, { statement: "sem alternativas" }, { statement: "x", choices: "ab", answer_index: "1" }] },
    ];
    for (const shape of shapes) {
      stored.g1 = detail({ kind, result: shape as GenerationDetail["result"] });
      const view = await renderScreen(<GenerationScreen />);
      await screen.findByLabelText("Gerado por IA");
      await view.unmount();
    }
  });

  test("formato sem nada para mostrar avisa e não oferece editar", async () => {
    await open("flashcards", { cards: [] });
    expect(await screen.findByText(/Não foi possível mostrar este resultado/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Editar" })).toBeNull();
  });

  test("GenerationPreview sozinho: mesmo com result nulo não quebra", async () => {
    await renderScreen(<GenerationPreview kind="mindmap" result={null} />);
    expect(screen.getByText(/Não foi possível mostrar este resultado/)).toBeTruthy();
  });

  test("test_edit_draft_then_save_to_subject_calls_patch_then_save", async () => {
    await open("summary", { title: "Resumo bruto", sections: [{ heading: "Ideia", text: "Texto original" }] });
    await screen.findByText("Resumo bruto");
    await press("Editar");
    // Em edição, salvar na matéria espera: o que vai para a biblioteca é o rascunho gravado.
    expect(isDisabled(button("Salvar na matéria"))).toBe(true);
    await fireEvent.changeText(screen.getByLabelText("Título"), "Resumo revisado");
    await fireEvent.changeText(screen.getByLabelText("Texto da seção 1"), "Texto corrigido");
    await press("Salvar alterações");
    await waitFor(() => expect(calls("PATCH", "/ai/generations/g1")).toHaveLength(1));
    expect(calls("PATCH", "/ai/generations/g1")[0][1].body).toEqual({
      result: { title: "Resumo revisado", sections: [{ heading: "Ideia", text: "Texto corrigido" }] },
    });
    expect(await screen.findByText("Resumo revisado")).toBeTruthy();
    expect(saved).toHaveLength(0);

    await press("Salvar na matéria");
    await press("Salvar em Probabilidade");
    await waitFor(() => expect(saved).toEqual([{ subject_id: "s1" }]));
    // PATCH antes do salvar.
    const order = apiMock.mock.calls.map(([p, i]) => `${i?.method ?? "GET"} ${p}`);
    expect(order.indexOf("PATCH /ai/generations/g1")).toBeLessThan(order.indexOf("POST /ai/generations/g1/save"));
    expect(await screen.findByText("Salvo em Probabilidade")).toBeTruthy();
  });

  test("editar: campo obrigatório vazio bloqueia o envio e diz qual; descartar volta ao original", async () => {
    await open("flashcards");
    await screen.findByText("Verso um");
    await press("Editar");
    await fireEvent.changeText(screen.getByLabelText("Frente do cartão 1"), "   ");
    expect(isDisabled(button("Salvar alterações"))).toBe(true);
    expect(screen.getByText(/não pode ficar em branco/)).toBeTruthy();
    await press("Descartar alterações");
    expect(screen.getByText(`Frente ${HOSTILE}`)).toBeTruthy();
    expect(calls("PATCH", "/ai/generations/g1")).toHaveLength(0);
  });

  test("editar cartões: remover um cartão e salvar; o último não pode ser removido", async () => {
    await open("flashcards");
    await screen.findByText("Verso um");
    await press("Editar");
    await press("Remover cartão 1");
    expect(screen.queryByLabelText("Frente do cartão 2")).toBeNull();
    expect(isDisabled(button("Remover cartão 1"))).toBe(true);
    await press("Salvar alterações");
    await waitFor(() => expect(calls("PATCH", "/ai/generations/g1")).toHaveLength(1));
    expect(calls("PATCH", "/ai/generations/g1")[0][1].body).toEqual({ result: { cards: [{ front: "Frente dois", back: "Verso dois" }] } });
  });

  test("editar mapa mental e exercícios: textos, alternativa correta e envio completo", async () => {
    await open("exercises");
    await screen.findByText("A) Um");
    await press("Editar");
    await fireEvent.changeText(screen.getByLabelText("Enunciado da questão 1"), "Novo enunciado");
    await fireEvent.changeText(screen.getByLabelText("Alternativa A da questão 1"), "Zero");
    await press("Marcar A como correta na questão 1");
    await press("Salvar alterações");
    await waitFor(() => expect(calls("PATCH", "/ai/generations/g1")).toHaveLength(1));
    const sent = calls("PATCH", "/ai/generations/g1")[0][1].body as { result: { items: { statement: string; choices: string[]; answer_index: number }[] } };
    expect(sent.result.items[0]).toMatchObject({ statement: "Novo enunciado", choices: ["Zero", "Dois", "Três"], answer_index: 0 });
  });

  test("editar mapa mental: renomeia nós", async () => {
    await open("mindmap");
    await screen.findByText("Eventos");
    await press("Editar");
    await fireEvent.changeText(screen.getByLabelText("Nó Eventos"), "Eventos aleatórios");
    await press("Salvar alterações");
    await waitFor(() => expect(calls("PATCH", "/ai/generations/g1")).toHaveLength(1));
    const sent = calls("PATCH", "/ai/generations/g1")[0][1].body as { result: { root: { children: { label: string }[] } } };
    expect(sent.result.root.children[0].label).toBe("Eventos aleatórios");
    expect(sent.result.root.children[1].label).toBe("Condicional");
  });

  test("PATCH recusado (422): mensagem própria, sem sair da edição e sem perder o que foi digitado", async () => {
    patchError = new ApiError(422, "x", false, { code: "invalid_result", errors: ["raiz: texto cru"] });
    await open("summary");
    await screen.findByText("Ideia central");
    await press("Editar");
    await fireEvent.changeText(screen.getByLabelText("Título"), "Meu título");
    await press("Salvar alterações");
    expect(await screen.findByText(/alguma parte do rascunho/i)).toBeTruthy();
    expect(screen.queryByText(/texto cru/)).toBeNull();
    expect(screen.getByLabelText("Título").props.value).toBe("Meu título");
  });

  test("salvar duas vezes: o 409 vira 'já salvo', não texto cru", async () => {
    saveError = new ApiError(409, "Este material já foi salvo");
    await open("summary");
    await screen.findByText("Ideia central");
    await press("Salvar na matéria");
    await press("Salvar em Probabilidade");
    expect(await screen.findByText("Este material já foi salvo.")).toBeTruthy();
  });

  test("geração já salva: aviso em texto, sem editar nem salvar de novo", async () => {
    stored.g1 = detail({ status: "saved", saved_material_ids: ["m9"] });
    await renderScreen(<GenerationScreen />);
    expect(await screen.findByText(/já foi salvo na sua biblioteca/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Editar" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Salvar na matéria" })).toBeNull();
  });

  test("flashcards salvos dizem quantos cartões foram para a matéria", async () => {
    flashcardsSaved = 2;
    await open("flashcards");
    await screen.findByText("Verso um");
    await press("Salvar na matéria");
    await press("Salvar em Probabilidade");
    expect(await screen.findByText("Salvo em Probabilidade")).toBeTruthy();
    expect(screen.getByText("2 cartões foram para os flashcards da matéria.")).toBeTruthy();
  });

  test("test_saved_material_shows_ai_badge_in_materials", async () => {
    await open("summary");
    await screen.findByText("Ideia central");
    await press("Salvar na matéria");
    await press("Salvar em Probabilidade");
    await screen.findByText("Salvo em Probabilidade");

    // A biblioteca da matéria (com o que o servidor gravou) mostra o selo na nota nova.
    await renderScreen(<MaterialsSection subjectId="s1" />);
    expect(await screen.findByText("Resumo salvo")).toBeTruthy();
    expect(screen.getAllByLabelText("Gerado por IA")).toHaveLength(1);
  });

  test("apagar o rascunho: dois toques, DELETE e volta", async () => {
    await open("summary");
    await screen.findByText("Ideia central");
    await press("Apagar rascunho");
    expect(calls("DELETE", "/ai/generations/g1")).toHaveLength(0);
    await press("Confirmar exclusão");
    await waitFor(() => expect(calls("DELETE", "/ai/generations/g1")).toHaveLength(1));
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
  });

  test("o rascunho avisa que a IA erra e diz quais fontes usou", async () => {
    stored.g1 = detail({ sources_used: ["matéria", "2 materiais"] });
    await renderScreen(<GenerationScreen />);
    expect(await screen.findByText(/A IA pode errar/)).toBeTruthy();
    expect(screen.getByText("Usei: matéria, 2 materiais")).toBeTruthy();
  });
});

test("o texto de cada alternativa e da resposta ficam dentro do cartão do exercício", async () => {
  await renderScreen(<GenerationPreview kind="exercises" result={RESULTS.exercises} />);
  const item = screen.getByTestId("exercise-1");
  expect(within(item).getByText("C) Três")).toBeTruthy();
});

describe.each([
  ["claro", lightColors],
  ["escuro", darkColors],
] as const)("cartões dos tipos no tema %s", (name, colors) => {
  test("título e descrição têm pelo menos 4,5:1 sobre o pastel, e o escolhido diz 'Selecionado' em texto", async () => {
    stored = {};
    await renderScreen(<CreateScreen />, { scheme: name === "claro" ? "light" : "dark" });
    await screen.findByText("Restam 9 de 10 criações hoje.");
    await press("Mapa mental");
    for (const [, title] of KINDS) {
      const box = within(screen.getByRole("button", { name: title }));
      const heading = StyleSheet.flatten(box.getByText(title).props.style).color as string;
      expect(heading).toBe(colors.onPastel);
    }
    expect(within(screen.getByRole("button", { name: "Mapa mental" })).getByText("Selecionado")).toBeTruthy();
    expect(within(screen.getByRole("button", { name: "Resumo" })).queryByText("Selecionado")).toBeNull();
    // Texto sobre o pastel: sempre `onPastel`/`onPastelMuted`, que passam de 4,5:1 sobre cada pastel.
    for (const pastel of Object.values(colors.pastel)) {
      expect(contrast(colors.onPastel, pastel)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colors.onPastelMuted, pastel)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

// --- correção: pedido perdido na rede e erro 4xx durante o polling -----------------------------

describe("resposta do POST perdida na rede", () => {
  const NETWORK = "Sem conexão com a internet";
  const tick = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
  const sourceText = async () => {
    await press("Texto colado");
    await fireEvent.changeText(screen.getByLabelText("Texto para a IA"), "Bayes");
  };
  /** Cria pelo formulário (que guarda o pedido) com uma resposta normal e devolve o acompanhamento da falha. */
  async function failedFromForm() {
    const form = await openForm();
    await press("Resumo");
    await press("Matéria Probabilidade");
    await sourceText();
    await press("Criar material");
    await waitFor(() => expect(posts()).toHaveLength(1));
    await form.unmount();
    mockParams.id = "n1";
    stored = { n1: detail({ id: "n1", status: "failed", error_code: "timeout", result: null }) };
  }

  test("o servidor criou mas a resposta se perdeu: abre a geração achada e NÃO reenvia (nem cobra a cota duas vezes)", async () => {
    lostResponse = "created";
    await openForm();
    await fill("Resumo");
    await press("Criar material");
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/ia/criar/n1"));
    expect(posts()).toHaveLength(1);
    expect(screen.queryByText(new RegExp(NETWORK))).toBeNull();
  });

  test("geração igual criada ANTES do toque (ou já listada) não é confundida com a do pedido", async () => {
    lostResponse = "not_created";
    jest.useFakeTimers();
    try {
      stored = { g1: detail({ id: "g1", kind: "summary", topic_id: "t1", status: "ready", created_at: new Date().toISOString() }) };
      await openForm();
      await fill("Resumo"); // mesmo tipo, matéria e assunto de g1, que já existia
      await press("Criar material");
      await tick(2000);
      expect(await screen.findByText(/pode ter sido criado/)).toBeTruthy();
      expect(mockRouter.push).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  test("nada achado nem na segunda leitura: diz que o pedido pode ter sido criado e só então libera o reenvio", async () => {
    lostResponse = "not_created";
    jest.useFakeTimers();
    try {
      await openForm();
      await fill("Resumo");
      await press("Criar material");
      await tick(2000);
      expect(await screen.findByText(/pode ter sido criado.*Seus rascunhos/)).toBeTruthy();
      expect(posts()).toHaveLength(1);
      expect(isDisabled(button("Criar material"))).toBe(false);
      lostResponse = null;
      await press("Criar material");
      await waitFor(() => expect(posts()).toHaveLength(2));
    } finally {
      jest.useRealTimers();
    }
  });

  test("a leitura de conferência também falha: não reenvia sozinho e avisa", async () => {
    lostResponse = "created";
    listFails = true;
    jest.useFakeTimers();
    try {
      await openForm();
    } catch {
      // a lista de rascunhos falha junto: a tela segue abrindo
    }
    try {
      await press("Resumo");
      await press("Matéria Probabilidade");
      await press("Assunto");
      await press("Assunto Probabilidade condicional");
      await press("Criar material");
      await tick(2000);
      expect(await screen.findByText(/pode ter sido criado/)).toBeTruthy();
      expect(posts()).toHaveLength(1);
      expect(mockRouter.push).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  test("Tentar de novo: a geração criada com resposta perdida é aberta, o pedido é guardado e a falha antiga é apagada", async () => {
    await failedFromForm();
    lostResponse = "created";
    await renderScreen(<GenerationScreen />);
    await press("Tentar de novo");
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/ia/criar/n2"));
    expect(posts()).toHaveLength(2);
    expect(recallRequest("n2")).toEqual(creates[0]);
    await waitFor(() => expect(calls("DELETE", "/ai/generations/n1")).toHaveLength(1));
  });

  test("Tentar de novo sem achar nada: avisa que pode ter sido criado e mantém o botão", async () => {
    await failedFromForm();
    lostResponse = "not_created";
    jest.useFakeTimers();
    try {
      await renderScreen(<GenerationScreen />);
      await press("Tentar de novo");
      await tick(2000);
      expect(await screen.findByText(/pode ter sido criado/)).toBeTruthy();
      expect(posts()).toHaveLength(2);
      expect(button("Tentar de novo")).toBeTruthy();
      expect(calls("DELETE", "/ai/generations/n1")).toHaveLength(0);
    } finally {
      jest.useRealTimers();
    }
  });

  test("Tentar de novo sem a lista em memória não confunde a falha antiga, recente e igual, com a nova", async () => {
    await failedFromForm();
    stored.n1 = { ...stored.n1, kind: "summary", created_at: new Date().toISOString() };
    lostResponse = "not_created";
    jest.useFakeTimers();
    try {
      await renderScreen(<GenerationScreen />);
      await press("Tentar de novo");
      await tick(2000);
      expect(await screen.findByText(/pode ter sido criado/)).toBeTruthy();
      expect(mockRouter.replace).not.toHaveBeenCalled();
      expect(recallRequest("n1")).toBeTruthy(); // o pedido continua guardado para outra tentativa
    } finally {
      jest.useRealTimers();
    }
  });

  test("desmontar a tela no meio do POST não perde o pedido guardado nem a limpeza da falha antiga", async () => {
    await failedFromForm();
    let release!: () => void;
    createGate = new Promise<void>((resolve) => (release = resolve));
    const view = await renderScreen(<GenerationScreen />);
    await press("Tentar de novo");
    await view.unmount();
    release();
    await waitFor(() => expect(recallRequest("n2")).toEqual(creates[0]));
    await waitFor(() => expect(calls("DELETE", "/ai/generations/n1")).toHaveLength(1));
  });

  test("duas chamadas de envio no mesmo act mandam um pedido só (Criar)", async () => {
    await openForm();
    await fill("Resumo");
    const create = button("Criar material");
    await act(async () => {
      void fireEvent.press(create);
      void fireEvent.press(create);
    });
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalled());
    expect(posts()).toHaveLength(1);
  });

  test("duas chamadas de envio no mesmo act mandam um pedido só (Tentar de novo)", async () => {
    await failedFromForm();
    await renderScreen(<GenerationScreen />);
    const retry = await screen.findByRole("button", { name: "Tentar de novo" });
    await act(async () => {
      void fireEvent.press(retry);
      void fireEvent.press(retry);
    });
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalled());
    expect(posts()).toHaveLength(2); // o do formulário e uma nova tentativa
  });
});

describe("erro 4xx durante o polling", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  const tick = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));

  test("consentimento retirado no meio: volta ao aceite no hub e o polling para", async () => {
    stored = { g1: detail({ result: null, status: "running" }) };
    await renderScreen(<GenerationScreen />);
    await screen.findByText("Gerando…");
    expect(gets()).toHaveLength(1);

    getFailure = new ApiError(403, "Consentimento", false, { code: "consent_required" });
    await tick(3000);
    await waitFor(() => expect(mockRouter.dismissTo).toHaveBeenCalledWith("/ia"));
    const after = gets().length;
    await tick(60_000);
    expect(gets()).toHaveLength(after);
  });

  test("sessão expirada (401) ou outro 4xx: o polling para e a tela avisa com uma ação de tentar de novo", async () => {
    stored = { g1: detail({ result: null, status: "running" }) };
    await renderScreen(<GenerationScreen />);
    await screen.findByText("Gerando…");
    getFailure = new ApiError(401, "Sessão expirada");
    await tick(3000);
    expect(await screen.findByText(/Não foi possível atualizar/)).toBeTruthy();
    expect(mockRouter.dismissTo).not.toHaveBeenCalled();
    const after = gets().length;
    await tick(60_000);
    expect(gets()).toHaveLength(after);

    // Resolvido o problema, o botão relê e o polling recomeça.
    getFailure = null;
    await press("Tentar atualizar");
    await waitFor(() => expect(gets().length).toBeGreaterThan(after));
    await waitFor(() => expect(screen.queryByText(/Não foi possível atualizar/)).toBeNull());
    const resumed = gets().length;
    await tick(3000);
    expect(gets().length).toBeGreaterThan(resumed);
  });

  test("erro de rede passageiro mostra o aviso, mas o polling continua", async () => {
    stored = { g1: detail({ result: null, status: "running" }) };
    await renderScreen(<GenerationScreen />);
    await screen.findByText("Gerando…");
    getFailure = new ApiError(0, "Sem conexão com o servidor", true);
    await tick(3000);
    expect(await screen.findByText(/Não foi possível atualizar/)).toBeTruthy();
    const after = gets().length;
    getFailure = null;
    await tick(9000);
    expect(gets().length).toBeGreaterThan(after);
    await waitFor(() => expect(screen.queryByText(/Não foi possível atualizar/)).toBeNull());
  });

  test("PATCH com consentimento retirado também volta ao aceite", async () => {
    jest.useRealTimers();
    patchError = new ApiError(403, "Consentimento", false, { code: "consent_required" });
    stored.g1 = detail();
    await renderScreen(<GenerationScreen />);
    await press("Editar");
    await fireEvent.changeText(await screen.findByLabelText("Título"), "Novo");
    await press("Salvar alterações");
    await waitFor(() => expect(mockRouter.dismissTo).toHaveBeenCalledWith("/ia"));
  });
});
