import { act, fireEvent, screen, waitFor, within } from "@testing-library/react-native";

import { ApiError, api } from "@/api/client";
import type {
  LessonOutput,
  RecordingDetail,
  RecordingPart,
  RecordingStatus,
  TranscriptSegment,
} from "@/api/types";
import RecordingScreen from "@/app/(tabs)/ia/gravar/[id]";
import RecordingsScreen from "@/app/(tabs)/ia/gravar/lista";

import { consent, me as makeMe, recording, usage as makeUsage } from "./helpers/ai";
import { darkColors, lightColors } from "@/ui/theme";

import { contrast } from "./helpers/contrast";
import { blurScreen, focusScreen, renderScreen } from "./helpers/render";

const mockRouter = {
  replace: jest.fn(),
  push: jest.fn(),
  back: jest.fn(),
  dismissTo: jest.fn(),
  canGoBack: jest.fn(() => true),
};
const mockParams: { id: string } = { id: "r1" };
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

// --- dados -------------------------------------------------------------------------------------

const HOSTILE = "<script>alert(1)</script> **negrito** [link](https://evil.example)";
const DELETE_AFTER = "2027-01-25T10:00:00Z"; // 25/01/2027 às 07:00 em São Paulo

const seg = (idx: number, text: string, over: Partial<TranscriptSegment> = {}): TranscriptSegment => ({
  idx,
  start_ms: idx * 12_000,
  end_ms: idx * 12_000 + 11_000,
  text,
  confidence: 0.95,
  low_confidence: false,
  ...over,
});
const SEGMENTS = [
  seg(0, "Bom dia, hoje vamos ver probabilidade condicional."),
  seg(1, "o denominador é só os casos em que B ocorreu [inaudível] ok", { confidence: 0.31, low_confidence: true }),
  seg(2, "Teorema de Bayes: P(A|B) = P(B|A) P(A) / P(B)"),
  seg(3, `Exemplo com texto estranho ${HOSTILE}`),
];

const item = (text: string, refs: number[] = [], needs_review = false) => ({ text, refs, needs_review });
const OUTPUT: RecordingDetail["output"] = {
  summary: item("A aula apresentou a probabilidade condicional.", [0]),
  concepts: [item("Probabilidade condicional é P(A|B).", [0, 2]), item("O denominador considera só os casos de B.", [1], true)],
  formulas: [item("P(A|B) = P(A e B) / P(B)", [2])],
  examples: [],
  important_points: [],
  review_questions: [item("Por que o denominador muda?", [], true)],
  flashcards: [{ front: "O que é P(A|B)?", back: "A probabilidade de A dado B.", refs: [0], needs_review: false }],
  truncated: false,
  ai_generated: true,
};

const ready = (over: Partial<RecordingDetail> = {}): RecordingDetail =>
  recording({
    status: "ready",
    duration_ms: 125_000,
    delete_after: DELETE_AFTER,
    output: OUTPUT,
    ...over,
  });

// --- servidor de mentira -----------------------------------------------------------------------

let stored: Record<string, RecordingDetail>;
let segments: TranscriptSegment[];
let pageSize: number;
let saved: Set<string>; // "gravação:matéria"
let calls: { method: string; path: string; body?: unknown }[];
let getFailure: ApiError | null;
let retryError: ApiError | null;

beforeEach(() => {
  apiMock.mockReset();
  Object.values(mockRouter).forEach((fn) => fn.mockClear());
  mockRouter.canGoBack.mockReturnValue(true);
  mockParams.id = "r1";
  stored = { r1: ready() };
  segments = SEGMENTS;
  pageSize = 100;
  saved = new Set();
  calls = [];
  getFailure = retryError = null;
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? "GET";
    const body = init?.body as Record<string, unknown> | undefined;
    calls.push({ method, path, body });
    if (path === "/me") return makeMe();
    if (path === "/ai/usage") return makeUsage();
    if (path === "/ai/consent") return consent();
    if (path === "/learn/subjects") return [subject("s1", "Probabilidade"), subject("s2", "Física")];
    if (path.startsWith("/materials?") || path.startsWith("/flashcards")) return [];
    if (path === "/recordings" || path.startsWith("/recordings?")) {
      const items = Object.values(stored).map(({ notes: _n, output: _o, ...out }) => out);
      return { items, next_cursor: null };
    }
    const m = path.match(/^\/recordings\/([^/?]+)(?:\/(transcript|output|save|retry))?(?:\?cursor=(.*))?$/);
    if (!m) throw new Error(`rota inesperada ${method} ${path}`);
    const [, id, sub, cursor] = m;
    const current = stored[id];
    if (!current) throw new ApiError(404, "Gravação não encontrada");
    if (method === "DELETE") {
      delete stored[id];
      return undefined;
    }
    if (sub === "transcript") {
      const from = cursor ? Number(cursor) + 1 : 0;
      const page = segments.slice(from, from + pageSize);
      const more = from + pageSize < segments.length;
      return { items: page, next_cursor: more ? String(page[page.length - 1].idx) : null };
    }
    if (sub === "output") {
      stored[id] = { ...current, output: { ...(body!.output as LessonOutput), truncated: current.output!.truncated, ai_generated: true } };
      return stored[id];
    }
    if (sub === "save") {
      const key = `${id}:${body!.subject_id}`;
      if (saved.has(key)) throw new ApiError(409, "Esta gravação já foi salva nesta matéria");
      saved.add(key);
      const parts = body!.parts as RecordingPart[];
      return {
        materials: parts.filter((p) => p !== "flashcards").map((p) => ({ id: `m-${p}`, title: p })),
        flashcards: parts.includes("flashcards") ? current.output!.flashcards.length : 0,
      };
    }
    if (sub === "retry") {
      if (retryError) throw retryError;
      stored[id] = { ...current, status: "summarizing", error_code: null, retryable: false };
      return stored[id];
    }
    if (method === "PATCH") {
      const days = body!.retention_days as number;
      const moved = new Date(Date.parse(current.delete_after!) + (days - current.retention_days) * 86_400_000);
      stored[id] = { ...current, retention_days: days as 7 | 30 | 90, delete_after: moved.toISOString() };
      return stored[id];
    }
    if (getFailure) throw getFailure;
    return { ...current };
  });
});

function subject(subject_id: string, name: string) {
  return {
    subject_id, name, is_catalog: true, exam_date: null, daily_minutes: 20, topic_count: 3,
    studied_seconds: 0, answered: 0, correct: 0, accuracy: null, progress: null,
  };
}

const called = (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path);
const gets = () => called("GET", "/recordings/r1");
const press = async (name: string | RegExp) => await fireEvent.press(await screen.findByRole("button", { name }));
const tick = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
const setStatus = (status: RecordingStatus, over: Partial<RecordingDetail> = {}) =>
  void (stored.r1 = { ...stored.r1, status, output: null, ...over });

// --- lista -------------------------------------------------------------------------------------

describe("lista de gravações", () => {
  test("test_list_shows_status_retention_and_empty_state", async () => {
    stored = {
      r1: ready({ title: "Aula de probabilidade" }),
      r2: recording({ id: "r2", title: "Aula de física", status: "transcribing", duration_ms: 3_725_000, retention_days: 90, delete_after: "2027-03-26T10:00:00Z" }),
      r3: recording({ id: "r3", title: "Aula sem áudio", status: "created" }),
      r4: recording({ id: "r4", title: "Aula que falhou", status: "failed", error_code: "no_speech", delete_after: DELETE_AFTER }),
    };
    await renderScreen(<RecordingsScreen />);
    await screen.findByText("Aula de probabilidade");
    // Estado em texto, com a duração quando existe.
    expect(screen.getByText("Pronta para conferir · 02:05")).toBeTruthy();
    expect(screen.getByText("Transcrevendo · 1:02:05")).toBeTruthy();
    expect(screen.getByText("Áudio não enviado")).toBeTruthy();
    expect(screen.getByText("Falhou")).toBeTruthy();
    // Retenção e a data de exclusão no fuso do perfil; antes do envio o prazo ainda não conta.
    expect(screen.getAllByText("Guardada por 30 dias · será apagada em 25/01/2027 às 07:00")).toHaveLength(2);
    expect(screen.getByText("Guardada por 90 dias · será apagada em 26/03/2027 às 07:00")).toBeTruthy();
    expect(screen.getByText("Guardada por 30 dias · o prazo conta a partir do envio do áudio")).toBeTruthy();

    // Abrir uma gravação leva à tela dela.
    await press(/Abrir a gravação Aula de física/);
    expect(mockRouter.push).toHaveBeenCalledWith("/ia/gravar/r2");
  });

  test("sem gravações a lista explica e oferece gravar", async () => {
    stored = {};
    await renderScreen(<RecordingsScreen />);
    expect(await screen.findByText("Nenhuma gravação ainda")).toBeTruthy();
    await press("Gravar uma aula");
    expect(mockRouter.push).toHaveBeenCalledWith("/ia/gravar");
  });

  test("test_delete_recording_two_taps_and_removes_from_list", async () => {
    stored = { r1: ready({ title: "Aula de probabilidade" }), r2: recording({ id: "r2", title: "Aula de física", status: "created" }) };
    await renderScreen(<RecordingsScreen />);
    await screen.findByText("Aula de física");

    await press("Apagar a gravação Aula de física");
    // O primeiro toque só pede confirmação.
    expect(called("DELETE", "/recordings/r2")).toHaveLength(0);
    expect(screen.getByText("Aula de física")).toBeTruthy();

    await press("Confirmar a exclusão de Aula de física");
    await waitFor(() => expect(called("DELETE", "/recordings/r2")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText("Aula de física")).toBeNull());
    expect(screen.getByText("Aula de probabilidade")).toBeTruthy();
    expect(called("DELETE", "/recordings/r1")).toHaveLength(0);
  });

  test("apagar na tela da gravação: dois toques, DELETE e a tela sai", async () => {
    await renderScreen(<RecordingScreen />);
    await press("Apagar gravação");
    expect(called("DELETE", "/recordings/r1")).toHaveLength(0);
    await press("Confirmar exclusão");
    await waitFor(() => expect(called("DELETE", "/recordings/r1")).toHaveLength(1));
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
  });
});

// --- processamento -----------------------------------------------------------------------------

describe("processamento", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test("test_processing_steps_show_queued_transcribing_summarizing_ready_with_text_not_only_color", async () => {
    setStatus("queued", { duration_ms: 125_000 });
    await renderScreen(<RecordingScreen />);
    // O estado de cada etapa é texto (rótulo de acessibilidade e palavra visível), não só cor.
    expect(await screen.findByLabelText("Na fila: etapa atual")).toBeTruthy();
    expect(screen.getByLabelText("Transcrevendo: a fazer")).toBeTruthy();
    expect(screen.getByLabelText("Resumindo: a fazer")).toBeTruthy();
    expect(screen.getByLabelText("Pronta para conferir: a fazer")).toBeTruthy();
    expect(screen.getByText("etapa atual")).toBeTruthy();

    setStatus("transcribing");
    await tick(3000);
    expect(await screen.findByLabelText("Transcrevendo: etapa atual")).toBeTruthy();
    expect(screen.getByLabelText("Na fila: concluída")).toBeTruthy();

    setStatus("summarizing");
    await tick(3000);
    expect(await screen.findByLabelText("Resumindo: etapa atual")).toBeTruthy();
    expect(screen.getByLabelText("Transcrevendo: concluída")).toBeTruthy();

    stored.r1 = ready();
    await tick(3000);
    // Pronta: o resumo aparece e o polling acabou.
    expect(await screen.findByText("A aula apresentou a probabilidade condicional.")).toBeTruthy();
    expect(screen.getByText("Gerado por IA")).toBeTruthy();
    const settled = gets().length;
    await tick(60_000);
    expect(gets()).toHaveLength(settled);
  });

  test("test_failed_shows_reason_and_retry_button_calls_retry", async () => {
    stored.r1 = recording({ status: "failed", error_code: "provider_error", retryable: true, duration_ms: 60_000, delete_after: DELETE_AFTER });
    await renderScreen(<RecordingScreen />);
    // O motivo é o texto em português do código, nunca o código nem texto do servidor.
    expect(await screen.findByText("O provedor de IA não conseguiu responder agora. Tente de novo em instantes.")).toBeTruthy();
    expect(screen.queryByText("provider_error")).toBeNull();
    expect(screen.getByText(/gasta a cota outra vez/)).toBeTruthy();
    // Falhou é estado final: nenhuma releitura sozinha.
    await tick(30_000);
    expect(gets()).toHaveLength(1);

    await press("Tentar de novo");
    await waitFor(() => expect(called("POST", "/recordings/r1/retry")).toHaveLength(1));
    // A resposta já traz o novo estado; a tela volta a acompanhar o processamento.
    expect(await screen.findByLabelText("Resumindo: etapa atual")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
  });

  test("falha que se repete não oferece tentar de novo", async () => {
    stored.r1 = recording({ status: "failed", error_code: "no_speech", retryable: false });
    segments = []; // nada foi transcrito: não há o que ler
    await renderScreen(<RecordingScreen />);
    expect(await screen.findByText("O áudio não tem nenhuma fala reconhecível.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
    expect(screen.getByText(/Apague a gravação e grave outra vez/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Salvar transcrição" })).toBeNull();
  });

  test("falha no resumo com a transcrição pronta mostra a transcrição e não manda apagar", async () => {
    stored.r1 = recording({ status: "failed", error_code: "output_too_long", retryable: false, duration_ms: 125_000 });
    await renderScreen(<RecordingScreen />);
    // Cada trecho continua legível, inclusive o de baixa confiança, com a marca.
    for (const s of SEGMENTS) expect(await screen.findByText(s.text)).toBeTruthy();
    expect(screen.getAllByText("Baixa confiança")).toHaveLength(1);
    // Texto próprio: nada de "trecho menor" (o aluno não escolhe isso aqui) nem de apagar a aula.
    expect(screen.getByText(/O resumo desta aula não foi gerado porque passou do limite de tamanho/)).toBeTruthy();
    expect(screen.queryByText(/Tente com um trecho menor/)).toBeNull();
    expect(screen.queryByText(/Apague a gravação e grave outra vez/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
  });

  test.each([false, true])("falha com transcrição: avisa que ela também vence e deixa salvá-la (repetível: %s)", async (retryable) => {
    stored.r1 = recording({ status: "failed", error_code: retryable ? "timeout" : "output_too_long", retryable, delete_after: DELETE_AFTER });
    await renderScreen(<RecordingScreen />);
    await screen.findByText(SEGMENTS[0].text);
    expect(screen.queryByText(/só sai daqui se você apagar/)).toBeNull();
    expect(screen.getByText(/A transcrição será apagada junto com a gravação em 25\/01\/2027/)).toBeTruthy();

    await press("Salvar transcrição");
    expect(await screen.findByText("Salvar transcrição na matéria")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Parte / })).toBeNull(); // só há uma parte
    await press("Salvar em Probabilidade");
    expect(await screen.findByText("Salvo em Probabilidade: 1 nota.")).toBeTruthy();
    expect(called("POST", "/recordings/r1/save").map((c) => c.body)).toEqual([{ subject_id: "s1", parts: ["transcript"] }]);
    await press("Salvar em Probabilidade");
    expect(await screen.findByText(/Esta gravação já foi salva nesta matéria/)).toBeTruthy();
  });

  test("falha que pode ser repetida mostra a transcrição junto do botão", async () => {
    stored.r1 = recording({ status: "failed", error_code: "timeout", retryable: true });
    await renderScreen(<RecordingScreen />);
    expect(await screen.findByText(SEGMENTS[0].text)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
  });

  test("tentar de novo recusado (cota) mostra o motivo e mantém o botão", async () => {
    stored.r1 = recording({ status: "failed", error_code: "timeout", retryable: true });
    retryError = new ApiError(429, "cota", false, { code: "quota_exceeded", which: "daily_generations", used: 10, limit: 10 });
    await renderScreen(<RecordingScreen />);
    await press("Tentar de novo");
    expect(await screen.findByText(/Você usou 10 de 10 criações de material de hoje/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
  });

  test("gravação sem áudio enviado explica e deixa apagar", async () => {
    stored.r1 = recording({ status: "created" });
    await renderScreen(<RecordingScreen />);
    expect(await screen.findByText(/o áudio não chegou ao servidor/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Apagar gravação" })).toBeTruthy();
    // Sem trabalho no servidor, nada a acompanhar.
    await tick(30_000);
    expect(gets()).toHaveLength(1);
  });

  test("test_polling_stops_on_unmount", async () => {
    setStatus("transcribing");
    const view = await renderScreen(<RecordingScreen />);
    await screen.findByLabelText("Transcrevendo: etapa atual");
    await tick(3000);
    expect(gets()).toHaveLength(2);

    await view.unmount();
    const count = gets().length;
    await tick(60_000);
    expect(gets()).toHaveLength(count);
    // Sair da tela não cancela o trabalho no servidor.
    expect(called("DELETE", "/recordings/r1")).toHaveLength(0);
  });

  test("sem foco o polling para, e voltar relê na hora", async () => {
    setStatus("summarizing");
    await renderScreen(<RecordingScreen />);
    await screen.findByLabelText("Resumindo: etapa atual");
    await blurScreen();
    const before = gets().length;
    await tick(30_000);
    expect(gets()).toHaveLength(before);
    await focusScreen();
    await waitFor(() => expect(gets().length).toBeGreaterThan(before));
  });

  test("erro 4xx durante o polling para o intervalo e avisa", async () => {
    setStatus("transcribing");
    await renderScreen(<RecordingScreen />);
    await screen.findByLabelText("Transcrevendo: etapa atual");
    getFailure = new ApiError(401, "Sessão expirada");
    await tick(3000);
    await screen.findByText(/Não foi possível atualizar/);
    const after = gets().length;
    await tick(60_000);
    expect(gets()).toHaveLength(after);
  });

  test("gravação que não existe mais mostra o aviso", async () => {
    mockParams.id = "nao-existe";
    await renderScreen(<RecordingScreen />);
    expect(await screen.findByText("Gravação não encontrada")).toBeTruthy();
  });
});

// --- transcrição -------------------------------------------------------------------------------

async function openTranscript() {
  await renderScreen(<RecordingScreen />);
  await screen.findByText("A aula apresentou a probabilidade condicional.");
  await fireEvent.press(screen.getByRole("tab", { name: "Transcrição" }));
}

describe("transcrição", () => {
  test("test_transcript_highlights_low_confidence_with_label_and_never_hides_text", async () => {
    await openTranscript();
    // Todo trecho aparece, com o texto exatamente como veio (inclusive o hostil, sem interpretar nada).
    for (const s of SEGMENTS) expect(await screen.findByText(s.text)).toBeTruthy();
    // Só o de baixa confiança tem a marca, em texto (e o resumo da contagem).
    expect(screen.getAllByText("Baixa confiança")).toHaveLength(1);
    expect(screen.getByText("1 trecho de baixa confiança")).toBeTruthy();
    const doubtful = screen.getByTestId("segment-1");
    expect(within(doubtful).getByText("Baixa confiança")).toBeTruthy();
    expect(within(doubtful).getByText("confira no áudio")).toBeTruthy();
    const normal = screen.getByTestId("segment-0");
    expect(within(normal).queryByText("Baixa confiança")).toBeNull();
    // Posição e tempo de cada trecho.
    expect(screen.getByText("Trecho 2 · 00:12")).toBeTruthy();
  });

  test("a marca de baixa confiança tem contraste suficiente sobre o fundo do trecho nos dois temas", () => {
    for (const c of [lightColors, darkColors]) expect(contrast(c.danger, c.surface)).toBeGreaterThanOrEqual(4.5);
  });

  test("transcrição sem baixa confiança diz isso", async () => {
    segments = [SEGMENTS[0], SEGMENTS[2]];
    await openTranscript();
    expect(await screen.findByText("Nenhum trecho de baixa confiança.")).toBeTruthy();
    expect(screen.queryByText("Baixa confiança")).toBeNull();
  });

  test("a transcrição vem em páginas e o resto é carregado sob pedido", async () => {
    pageSize = 2;
    await openTranscript();
    await screen.findByText(SEGMENTS[1].text);
    expect(screen.queryByText(SEGMENTS[3].text)).toBeNull();
    await press("Carregar mais trechos");
    expect(await screen.findByText(SEGMENTS[3].text)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Carregar mais trechos" })).toBeNull();
  });
});

// --- resumo: conferência, edição e salvar -----------------------------------------------------

describe("resumo da aula", () => {
  test("test_output_items_with_needs_review_show_verify_marker_and_link_to_cited_segments", async () => {
    await renderScreen(<RecordingScreen />);
    await screen.findByText("O denominador considera só os casos de B.");
    // Os dois itens que a IA marcou ganham a marca em texto; os outros não.
    expect(screen.getAllByText("Verificar")).toHaveLength(2);
    expect(screen.getByText("2 itens para verificar")).toBeTruthy();
    expect(within(screen.getByTestId("item-concepts-1")).getByText("Verificar")).toBeTruthy();
    expect(within(screen.getByTestId("item-concepts-0")).queryByText("Verificar")).toBeNull();
    // Item sem trechos citados não tem link; com trechos, o link leva a eles.
    expect(within(screen.getByTestId("item-review_questions-0")).getByText("Verificar")).toBeTruthy();
    const noRefs = screen.getByTestId("item-review_questions-0");
    expect(within(noRefs).queryByText("Citado em:")).toBeNull();

    await fireEvent.press(screen.getByRole("button", { name: "Ver o trecho citado: Trecho 2" }));
    expect(await screen.findByText("Trechos citados pelo item")).toBeTruthy();
    // Os trechos aparecem logo abaixo do item tocado, sem trocar de aba: nada a rolar para achá-los.
    const panel = within(screen.getByTestId("item-concepts-1")).getByTestId("cited-segments");
    expect(screen.getByRole("tab", { name: "Resumo" }).props.accessibilityState.selected).toBe(true);
    expect(screen.getByText("A aula apresentou a probabilidade condicional.")).toBeTruthy();
    expect(screen.getAllByTestId("cited-segments")).toHaveLength(1);
    expect(await within(panel).findByText(SEGMENTS[1].text)).toBeTruthy();
    expect(within(panel).getByText("Baixa confiança")).toBeTruthy();
    expect(within(panel).queryByText(SEGMENTS[0].text)).toBeNull();
    // Fechar os trechos citados volta só à lista.
    await fireEvent.press(within(panel).getByRole("button", { name: "Fechar trechos citados" }));
    expect(screen.queryByText("Trechos citados pelo item")).toBeNull();
  });

  test("trecho citado numa página ainda não lida é buscado até achar", async () => {
    pageSize = 1;
    await renderScreen(<RecordingScreen />);
    await screen.findByText("Probabilidade condicional é P(A|B).");
    await fireEvent.press(screen.getByRole("button", { name: "Ver os trechos citados: Trecho 1, Trecho 3" }));
    await screen.findByText("Trechos citados pelo item");
    const panel = within(screen.getByTestId("item-concepts-0")).getByTestId("cited-segments");
    // O trecho 3 (idx 2) só vem na terceira página.
    await waitFor(() => expect(within(panel).getByText(SEGMENTS[2].text)).toBeTruthy());
    expect(within(panel).getByText(SEGMENTS[0].text)).toBeTruthy();
  });

  test("resumo de aula longa avisa que cobre só o começo", async () => {
    stored.r1 = ready({ output: { ...OUTPUT!, truncated: true } });
    await renderScreen(<RecordingScreen />);
    expect(await screen.findByText(/cobre só a parte inicial/)).toBeTruthy();
  });

  test("test_edit_output_then_save_selected_parts_to_subject", async () => {
    await renderScreen(<RecordingScreen />);
    await press("Editar resumo");
    // Corrige o texto e confirma que conferiu o item marcado.
    const field = await screen.findByLabelText("Conceitos, item 2");
    await fireEvent.changeText(field, "O denominador considera só os casos em que B ocorreu.");
    await fireEvent.press(screen.getByRole("button", { name: "Tirar a marca de verificar de Conceitos, item 2" }));
    await press("Salvar alterações");

    await waitFor(() => expect(called("PATCH", "/recordings/r1/output")).toHaveLength(1));
    const sent = called("PATCH", "/recordings/r1/output")[0].body as { output: LessonOutput & Record<string, unknown> };
    expect(sent.output.concepts[1]).toEqual({
      text: "O denominador considera só os casos em que B ocorreu.",
      refs: [1], // os trechos citados continuam
      needs_review: false,
    });
    expect(sent.output.concepts[0]).toEqual(OUTPUT!.concepts[0]);
    // Só o que o servidor aceita: nada de `truncated` nem `ai_generated`.
    expect(sent.output).not.toHaveProperty("truncated");
    expect(sent.output).not.toHaveProperty("ai_generated");
    // Voltou para a leitura com o texto novo e uma marca a menos.
    expect(await screen.findByText("O denominador considera só os casos em que B ocorreu.")).toBeTruthy();
    expect(screen.getAllByText("Verificar")).toHaveLength(1);

    // Salvar: escolhe as partes e a matéria.
    await press("Salvar na matéria");
    await fireEvent.press(await screen.findByRole("button", { name: "Parte Fórmulas" }));
    await fireEvent.press(screen.getByRole("button", { name: "Parte Transcrição" }));
    await press("Salvar em Probabilidade");
    await waitFor(() => expect(called("POST", "/recordings/r1/save")).toHaveLength(1));
    expect(called("POST", "/recordings/r1/save")[0].body).toEqual({
      subject_id: "s1",
      parts: ["summary", "concepts", "review_questions", "flashcards", "transcript"],
    });
    expect(await screen.findByText("Salvo em Probabilidade: 4 notas e 1 flashcard.")).toBeTruthy();
  });

  test("editar: campo em branco bloqueia o envio com o motivo e descartar não envia nada", async () => {
    await renderScreen(<RecordingScreen />);
    await press("Editar resumo");
    await fireEvent.changeText(await screen.findByLabelText("Texto do resumo"), "   ");
    expect(screen.getByText("O resumo: há um item em branco. Preencha ou remova.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Salvar alterações" }).props.accessibilityState.disabled).toBe(true);
    await press("Descartar alterações");
    expect(await screen.findByText("A aula apresentou a probabilidade condicional.")).toBeTruthy();
    expect(called("PATCH", "/recordings/r1/output")).toHaveLength(0);
  });

  test("editar: remover um item e um cartão chega ao servidor", async () => {
    await renderScreen(<RecordingScreen />);
    await press("Editar resumo");
    await fireEvent.press(await screen.findByRole("button", { name: "Remover Perguntas de revisão, item 1" }));
    await fireEvent.press(screen.getByRole("button", { name: "Remover cartão 1" }));
    await press("Salvar alterações");
    await waitFor(() => expect(called("PATCH", "/recordings/r1/output")).toHaveLength(1));
    const sent = called("PATCH", "/recordings/r1/output")[0].body as { output: LessonOutput };
    expect(sent.output.review_questions).toEqual([]);
    expect(sent.output.flashcards).toEqual([]);
  });

  test("test_save_twice_shows_already_saved", async () => {
    await renderScreen(<RecordingScreen />);
    await press("Salvar na matéria");
    await press("Salvar em Probabilidade");
    expect(await screen.findByText(/Salvo em Probabilidade/)).toBeTruthy();
    await press("Salvar em Probabilidade");
    expect(
      await screen.findByText("Esta gravação já foi salva nesta matéria. Escolha outra matéria ou procure o material na biblioteca."),
    ).toBeTruthy();
    // Outra matéria ainda aceita.
    await press("Salvar em Física");
    expect(await screen.findByText(/Salvo em Física/)).toBeTruthy();
    expect(called("POST", "/recordings/r1/save")).toHaveLength(3);
  });

  test("salvar sem nenhuma parte escolhida não envia", async () => {
    await renderScreen(<RecordingScreen />);
    await press("Salvar na matéria");
    for (const name of ["Resumo", "Conceitos", "Fórmulas", "Perguntas de revisão", "Flashcards"])
      await fireEvent.press(await screen.findByRole("button", { name: `Parte ${name}` }));
    expect(screen.getByText("Escolha ao menos uma parte.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Salvar em Probabilidade" }).props.accessibilityState.disabled).toBe(true);
    expect(called("POST", "/recordings/r1/save")).toHaveLength(0);
  });

  test("test_ready_recording_offers_create_material_from_it", async () => {
    await renderScreen(<RecordingScreen />);
    await press("Criar material a partir desta aula");
    expect(mockRouter.push).toHaveBeenCalledWith({ pathname: "/ia/criar", params: { recording_id: "r1" } });
  });

  test("só a gravação pronta oferece resumo, salvar e criar material", async () => {
    stored.r1 = recording({ status: "summarizing" });
    await renderScreen(<RecordingScreen />);
    await screen.findByLabelText("Resumindo: etapa atual");
    for (const name of ["Salvar na matéria", "Editar resumo", "Criar material a partir desta aula"])
      expect(screen.queryByRole("button", { name })).toBeNull();
  });
});

// --- retenção ----------------------------------------------------------------------------------

describe("retenção", () => {
  test("test_change_retention_shows_delete_after_date", async () => {
    await renderScreen(<RecordingScreen />);
    expect(await screen.findByText("Guardada por 30 dias · será apagada em 25/01/2027 às 07:00")).toBeTruthy();
    await press("Guardar por 90 dias");
    await waitFor(() => expect(called("PATCH", "/recordings/r1")).toHaveLength(1));
    expect(called("PATCH", "/recordings/r1")[0].body).toEqual({ retention_days: 90 });
    // A data nova vem do servidor (o prazo conta do envio, não de agora).
    expect(await screen.findByText("Guardada por 90 dias · será apagada em 26/03/2027 às 07:00")).toBeTruthy();
    // Tocar no prazo que já vale não envia nada.
    await press("Guardar por 90 dias");
    expect(called("PATCH", "/recordings/r1")).toHaveLength(1);
  });
});

describe("retenção curta", () => {
  const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

  test("encurtar para um prazo que já passou pede confirmação e avisa que apaga agora", async () => {
    // Enviada há 27 dias (vence em 3): 7 dias já passaram, e o servidor apagaria na próxima limpeza.
    stored.r1 = ready({ retention_days: 30, delete_after: inDays(3) });
    await renderScreen(<RecordingScreen />);
    await screen.findByText(/Guardada por 30 dias/);
    await press("Guardar por 7 dias");
    // O primeiro toque não envia nada.
    expect(called("PATCH", "/recordings/r1")).toHaveLength(0);
    expect(await screen.findByText(/prazo de 7 dias já passou/)).toBeTruthy();
    expect(screen.getByText(/serão apagados agora/)).toBeTruthy();

    await press("Manter o prazo atual");
    expect(called("PATCH", "/recordings/r1")).toHaveLength(0);
    expect(screen.queryByText(/prazo de 7 dias já passou/)).toBeNull();

    await press("Guardar por 7 dias");
    await press("Apagar agora");
    await waitFor(() => expect(called("PATCH", "/recordings/r1")).toHaveLength(1));
    expect(called("PATCH", "/recordings/r1")[0].body).toEqual({ retention_days: 7 });
  });

  test("encurtar para um prazo que ainda não passou envia direto", async () => {
    stored.r1 = ready({ retention_days: 30, delete_after: inDays(20) });
    await renderScreen(<RecordingScreen />);
    await screen.findByText(/Guardada por 30 dias/);
    await press("Guardar por 7 dias"); // 20 - 23 = -3 dias: passou
    expect(called("PATCH", "/recordings/r1")).toHaveLength(0);
    await press("Manter o prazo atual");
    await press("Guardar por 90 dias"); // alongar nunca pede confirmação
    await waitFor(() => expect(called("PATCH", "/recordings/r1")).toHaveLength(1));
  });
});

describe("página da transcrição que falha", () => {
  test("erro 4xx na segunda página não repete o pedido sem parar; o botão tenta de novo", async () => {
    pageSize = 1;
    const base = apiMock.getMockImplementation()!;
    let failing = true;
    apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
      if (failing && path.startsWith("/recordings/r1/transcript?cursor=")) {
        calls.push({ method: "GET", path });
        await new Promise((resolve) => setTimeout(resolve, 5)); // a rede real nunca responde na hora
        throw new ApiError(403, "Proibido");
      }
      return base(path, init);
    });
    await renderScreen(<RecordingScreen />);
    await screen.findByText("Probabilidade condicional é P(A|B).");
    // O item cita o trecho 3, que está numa página que não vem.
    await fireEvent.press(screen.getByRole("button", { name: "Ver os trechos citados: Trecho 1, Trecho 3" }));
    await screen.findByText("Trechos citados pelo item");
    await waitFor(() => expect(screen.getByText(/Não foi possível carregar o resto/)).toBeTruthy());
    const settled = called("GET", "/recordings/r1/transcript?cursor=0").length;
    expect(settled).toBeGreaterThanOrEqual(1);
    await act(async () => void (await new Promise((r) => setTimeout(r, 300))));
    expect(called("GET", "/recordings/r1/transcript?cursor=0")).toHaveLength(settled);
    // Não fica "carregando…" para sempre.
    expect(screen.queryByText("Trecho 3: carregando…")).toBeNull();
    expect(screen.getByText("Trecho 3 não está disponível agora. Use Carregar mais trechos para tentar de novo.")).toBeTruthy();

    // O botão é a nova tentativa, uma por toque.
    failing = false;
    await press("Carregar mais trechos");
    await waitFor(() => expect(within(screen.getByTestId("cited-segments")).getByText(SEGMENTS[2].text)).toBeTruthy());
  });
});
