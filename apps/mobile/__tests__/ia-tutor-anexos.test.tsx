import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { Platform } from "react-native";

import { ApiError, api } from "@/api/client";
import type { ConversationOut, Material, Me, SentTutorMessage, TutorMessageIn, TutorMessageOut } from "@/api/types";
import TutorChatScreen from "@/app/(tabs)/ia/tutor/[id]";
import TutorListScreen from "@/app/(tabs)/ia/tutor/index";
import { tutorAttachmentIssue } from "@/features/ia/attachments";
import { PRIVATE_PROFILE_TEXT } from "@/features/rede/PrivateProfileNotice";
import { saveDraft, takeStaleDraftFileIds } from "@/features/ia/tutorDrafts";
import type { AttachmentItem } from "@/features/rede/composer";
import * as upload from "@/lib/upload";

import { consent, conversation, me as makeMe, tutorMessage, usage } from "./helpers/ai";
import { renderScreen } from "./helpers/render";

let mockRouteId = "c1";
const mockRouter = {
  replace: jest.fn(),
  push: jest.fn(),
  back: jest.fn(),
  dismissTo: jest.fn(),
  canGoBack: jest.fn(() => true),
};
jest.mock("expo-router", () => {
  const React = require("react");
  return {
    useRouter: () => mockRouter,
    useLocalSearchParams: () => ({ id: mockRouteId }),
    useFocusEffect: (effect: () => void | (() => void)) => React.useEffect(effect, [effect]),
  };
});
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
  pickPhoto: jest.fn(),
}));

const apiMock = api as jest.Mock;
const pickImage = upload.pickImage as jest.Mock;
const pickPdf = upload.pickPdf as jest.Mock;
const pickPhoto = upload.pickPhoto as jest.Mock;

const MIB = 1024 * 1024;
const LOST = new ApiError(0, "Sem conexão com o servidor", true);

// --- servidor de mentira -----------------------------------------------------------------------

let conv: Partial<ConversationOut>;
let stored: TutorMessageOut[];
let mimes: Record<string, string>; // id do arquivo -> tipo, para as mensagens gravadas
let me: Me;
let consentState: ReturnType<typeof consent>;
let materials: Material[];
let onSend: (body: TutorMessageIn) => Promise<SentTutorMessage>;
let onSave: (aiMessageId: string) => Promise<unknown>;
let fileSeq: number;
let seq: number;

function saveAndAnswer(body: TutorMessageIn): SentTutorMessage {
  seq += 1;
  const user_message = tutorMessage({
    id: `u${seq}`,
    role: "user",
    content: body.text ?? "",
    mode: body.mode ?? "free",
    files: (body.file_ids ?? []).map((id) => ({ id, mime: mimes[id] ?? "image/jpeg" })),
  });
  const assistant_message = tutorMessage({
    id: `a${seq}`,
    role: "assistant",
    content: `Resposta ${seq}`,
    mode: body.mode ?? "free",
    ai_generated: true,
  });
  stored.push(user_message, assistant_message);
  return {
    user_message,
    assistant_message,
    sources_used: [],
    usage: { model: "m", input_tokens: 1, output_tokens: 1 },
    truncated: false,
    pdf_truncated: false,
  };
}

const material = (over: Partial<Material>): Material => ({
  id: "m1",
  subject_id: "s1",
  kind: "note",
  title: "Nota",
  body: "texto",
  url: null,
  file_id: null,
  origin: "own",
  source_label: null,
  created_at: "2026-12-20T10:00:00Z",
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

beforeEach(() => {
  apiMock.mockReset();
  [pickImage, pickPdf, pickPhoto].forEach((fn) => fn.mockReset());
  Object.values(mockRouter).forEach((fn) => fn.mockClear());
  mockRouter.canGoBack.mockReturnValue(true);
  mockRouteId = "c1";
  takeStaleDraftFileIds("-"); // o guardado de anexos e memoria do modulo: nada passa de um teste para o outro
  conv = {};
  stored = [];
  mimes = {};
  fileSeq = 0;
  seq = 0;
  materials = [];
  me = makeMe({ profile_visibility: "public" });
  consentState = consent();
  onSend = async (body) => saveAndAnswer(body);
  onSave = async () => material({ id: "novo", origin: "ai", ai_generated: true } as Partial<Material>);
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? "GET";
    if (path === "/me") return me;
    if (path === "/ai/usage") return usage();
    if (path === "/ai/consent") return consentState;
    if (path === "/learn/subjects") return [card("s1", "Física"), card("s2", "Química")];
    if (path.startsWith("/materials?")) return materials;
    if (path === "/files" && method === "POST") {
      fileSeq += 1;
      const id = `f${fileSeq}`;
      mimes[id] = nextMime;
      return { id, mime: nextMime, size_bytes: 10 };
    }
    if (path.startsWith("/files/") && method === "DELETE") return undefined;
    if (path === "/ai/conversations" && method === "POST") return conversation({ id: "c9", ...(init!.body as object) });
    if (path === "/ai/conversations") return { items: [], next_cursor: null };
    if (path === "/ai/conversations/c1" && method === "GET")
      return { ...conversation({ message_count: stored.length, ...conv }), messages: [...stored] };
    if (path === "/ai/conversations/c2" && method === "GET") return { ...conversation({ id: "c2" }), messages: [] };
    if (path === "/ai/conversations/c1/messages" && method === "POST") return onSend(init!.body as TutorMessageIn);
    if (/^\/ai\/messages\/.+\/save-to-subject$/.test(path) && method === "POST") return onSave(path.split("/")[3]);
    throw new Error(`rota inesperada ${method} ${path}`);
  });
});

let nextMime = "image/jpeg";
let webOs: { restore: () => void } | null = null;
afterEach(() => {
  webOs?.restore(); // `Platform.OS` volta ao do teste: os outros testes sao do celular
  webOs = null;
});

const field = () => screen.getByLabelText("Escreva sua pergunta");
const sendButton = () => screen.getByRole("button", { name: "Enviar" });
const isDisabled = (el: { props: { accessibilityState?: { disabled?: boolean } } }) =>
  el.props.accessibilityState?.disabled === true;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const maybeButton = (name: string | RegExp) => screen.queryByRole("button", { name });
const sendsOf = () =>
  apiMock.mock.calls
    .filter(([p, i]) => p === "/ai/conversations/c1/messages" && i?.method === "POST")
    .map(([, i]) => i.body as TutorMessageIn);
const uploads = () => apiMock.mock.calls.filter(([p, i]) => p === "/files" && i?.method === "POST");
const deletes = () =>
  apiMock.mock.calls.filter(([p, i]) => String(p).startsWith("/files/") && i?.method === "DELETE").map(([p]) => p);

const image = (name = "foto.jpg", size = 1 * MIB) => ({ uri: `file:///${name}`, name, mimeType: "image/jpeg", size });
const pdf = (name = "aula.pdf", size = 1 * MIB) => ({ uri: `file:///${name}`, name, mimeType: "application/pdf", size });

async function openChat(opts: { messages?: TutorMessageOut[] } = {}) {
  stored = opts.messages ? [...opts.messages] : [];
  const view = await renderScreen(<TutorChatScreen />);
  await screen.findByLabelText("Escreva sua pergunta");
  return view;
}
async function attach(picker: jest.Mock, label: string, file: unknown, mime = "image/jpeg") {
  nextMime = mime;
  picker.mockResolvedValueOnce(file);
  await fireEvent.press(button(label));
}
const type = (text: string) => fireEvent.changeText(field(), text);

// --- anexos ------------------------------------------------------------------------------------

describe("anexos: foto, galeria e PDF", () => {
  test("foto da camera e da galeria sobem como arquivos e so depois vao na mensagem por file_ids", async () => {
    await openChat();
    await attach(pickPhoto, "Tirar foto", image("camera.jpg"));
    expect(await screen.findByLabelText("Remover anexo camera.jpg")).toBeTruthy();
    await attach(pickImage, "Escolher da galeria", image("galeria.jpg"));
    expect(await screen.findByLabelText("Remover anexo galeria.jpg")).toBeTruthy();
    expect(uploads()).toHaveLength(2);
    expect(sendsOf()).toHaveLength(0); // subir nao envia a mensagem

    await type("Confira o item b");
    await fireEvent.press(sendButton());
    expect(await screen.findByText("Resposta 1")).toBeTruthy();
    expect(sendsOf()).toEqual([{ text: "Confira o item b", mode: "free", file_ids: ["f1", "f2"] }]);
    // Os anexos foram para a mensagem: a bandeja esvaziou e nada foi apagado.
    expect(screen.queryByLabelText("Remover anexo camera.jpg")).toBeNull();
    expect(deletes()).toEqual([]);
    expect(screen.getByText("2 imagens anexadas")).toBeTruthy();
  });

  test("so com anexo (sem texto) tambem envia; sem texto e sem anexo continua desligado", async () => {
    await openChat();
    expect(isDisabled(sendButton())).toBe(true);
    await attach(pickPhoto, "Tirar foto", image("so-foto.jpg"));
    await screen.findByLabelText("Remover anexo so-foto.jpg");
    expect(isDisabled(sendButton())).toBe(false);
    await fireEvent.press(sendButton());
    expect(await screen.findByText("Resposta 1")).toBeTruthy();
    expect(sendsOf()[0]).toEqual({ text: "", mode: "free", file_ids: ["f1"] });
  });

  test("o modo Conferir resolucao manda mode check com o anexo", async () => {
    await openChat();
    await attach(pickPhoto, "Tirar foto", image("resolucao.jpg"));
    await screen.findByLabelText("Remover anexo resolucao.jpg");
    await fireEvent.press(button("Conferir resolução"));
    expect(await screen.findByText("Resposta 1")).toBeTruthy();
    expect(sendsOf()[0]).toMatchObject({ mode: "check", file_ids: ["f1"] });
    expect(sendsOf()[0].text).toBeTruthy();
  });

  test("imagem acima de 5 MiB e barrada ANTES do upload com texto claro; 5 MiB exatos passa", async () => {
    await openChat();
    await attach(pickImage, "Escolher da galeria", image("grande.jpg", 5 * MIB + 1));
    expect(await screen.findByText(/mais de 5 MB/)).toBeTruthy();
    expect(uploads()).toHaveLength(0);
    expect(screen.queryByLabelText("Remover anexo grande.jpg")).toBeNull();

    await attach(pickImage, "Escolher da galeria", image("limite.jpg", 5 * MIB));
    expect(await screen.findByLabelText("Remover anexo limite.jpg")).toBeTruthy();
    expect(uploads()).toHaveLength(1);
    expect(screen.queryByText(/mais de 5 MB/)).toBeNull(); // o aviso some quando o proximo anexo e aceito
  });

  test("no maximo 3 imagens e 1 PDF por mensagem: o excedente nem sobe", async () => {
    await openChat();
    for (const n of [1, 2, 3]) await attach(pickImage, "Escolher da galeria", image(`i${n}.jpg`));
    await screen.findByLabelText("Remover anexo i3.jpg");
    expect(screen.getByText("Imagens 3/3 · PDF 0/1")).toBeTruthy();
    // A quarta imagem: os botoes de imagem desligam e, se o seletor ainda devolvesse uma, nao subiria.
    expect(isDisabled(button("Tirar foto"))).toBe(true);
    expect(isDisabled(button("Escolher da galeria"))).toBe(true);
    expect(uploads()).toHaveLength(3);

    await attach(pickPdf, "Anexar PDF", pdf("aula.pdf"), "application/pdf");
    await screen.findByLabelText("Remover anexo aula.pdf");
    expect(screen.getByText("Imagens 3/3 · PDF 1/1")).toBeTruthy();
    expect(isDisabled(button("Anexar PDF"))).toBe(true);
    expect(uploads()).toHaveLength(4);

    await type("Resolva");
    await fireEvent.press(sendButton());
    expect(await screen.findByText("Resposta 1")).toBeTruthy();
    expect(sendsOf()[0].file_ids).toEqual(["f1", "f2", "f3", "f4"]);
  });

  test("a regra das quantidades e dos tipos vale tambem quando o seletor devolve o arquivo mesmo assim", () => {
    const done = (name: string, mime: string): AttachmentItem => ({
      key: name,
      picked: { uri: name, name, mimeType: mime },
      name,
      mime,
      status: "done",
      fileId: name,
    });
    const three = ["1", "2", "3"].map((n) => done(`i${n}.jpg`, "image/jpeg"));
    expect(tutorAttachmentIssue(image("4.jpg"), three)).toMatch(/No máximo 3 imagens/);
    expect(tutorAttachmentIssue(pdf("a.pdf"), three)).toBeNull(); // o PDF e outra vaga
    expect(tutorAttachmentIssue(pdf("b.pdf"), [done("a.pdf", "application/pdf")])).toMatch(/No máximo 1 PDF/);
    expect(tutorAttachmentIssue(image("g.jpg", 5 * MIB + 1), [])).toMatch(/mais de 5 MB/);
    expect(tutorAttachmentIssue(image("ok.jpg", 5 * MIB), [])).toBeNull();
    expect(tutorAttachmentIssue(image("sem-tamanho.jpg", undefined), [])).toBeNull(); // o servidor decide
    expect(tutorAttachmentIssue({ uri: "x", name: "x.gif", mimeType: "image/gif" }, [])).toMatch(/PNG, JPEG ou WebP/);
    expect(tutorAttachmentIssue({ uri: "x", name: "x.docx", mimeType: "application/msword" }, [])).toMatch(/não é aceito/);
  });

  test("remover um anexo ja enviado e nao usado apaga o arquivo no servidor e ele nao vai na mensagem", async () => {
    await openChat();
    await attach(pickPhoto, "Tirar foto", image("a.jpg"));
    await attach(pickPhoto, "Tirar foto", image("b.jpg"));
    await screen.findByLabelText("Remover anexo b.jpg");
    await fireEvent.press(screen.getByLabelText("Remover anexo a.jpg"));
    await waitFor(() => expect(deletes()).toEqual(["/files/f1"]));
    expect(screen.queryByLabelText("Remover anexo a.jpg")).toBeNull();
    await type("Só a segunda");
    await fireEvent.press(sendButton());
    expect(await screen.findByText("Resposta 1")).toBeTruthy();
    expect(sendsOf()[0].file_ids).toEqual(["f2"]);
  });

  test("enquanto um anexo sobe ou falhou, Enviar fica desligado e diz por que", async () => {
    let finish: (value: unknown) => void = () => {};
    await openChat();
    const original = apiMock.getMockImplementation()!;
    apiMock.mockImplementation((path: string, init?: { method?: string }) =>
      path === "/files" && init?.method === "POST"
        ? new Promise((resolve) => (finish = resolve))
        : original(path, init as never),
    );
    await type("pergunta");
    pickImage.mockResolvedValueOnce(image("lenta.jpg"));
    await fireEvent.press(button("Escolher da galeria"));
    expect(await screen.findByText("Enviando…")).toBeTruthy();
    expect(isDisabled(sendButton())).toBe(true);
    expect(screen.getByText("Aguarde o envio dos anexos.")).toBeTruthy();
    await act(async () => finish({ id: "f1", mime: "image/jpeg", size_bytes: 1 }));
    await waitFor(() => expect(isDisabled(sendButton())).toBe(false));
  });

  test("na web: so seletor de arquivos, sem camera", async () => {
    webOs = jest.replaceProperty(Platform, "OS", "web");
    await openChat();
    expect(maybeButton("Tirar foto")).toBeNull();
    expect(maybeButton("Escolher da galeria")).toBeNull();
    await attach(pickImage, "Escolher imagem", image("web.png"), "image/png");
    expect(await screen.findByLabelText("Remover anexo web.png")).toBeTruthy();
    expect(button("Anexar PDF")).toBeTruthy();
    expect(pickPhoto).not.toHaveBeenCalled();
  });

  test("no celular ha camera e galeria (e nao o seletor generico)", async () => {
    await openChat();
    expect(button("Tirar foto")).toBeTruthy();
    expect(button("Escolher da galeria")).toBeTruthy();
    expect(maybeButton("Escolher imagem")).toBeNull();
  });

  test("Voltar com anexos sem usar apaga os arquivos (nao ficam contando no teto)", async () => {
    await openChat();
    await attach(pickPhoto, "Tirar foto", image("rascunho.jpg"));
    await screen.findByLabelText("Remover anexo rascunho.jpg");
    await fireEvent.press(button("Voltar"));
    await waitFor(() => expect(deletes()).toEqual(["/files/f1"]));
    expect(mockRouter.back).toHaveBeenCalled();
  });

  test("Voltar depois de a mensagem falhar tambem apaga os anexos dela (nunca usados)", async () => {
    onSend = async () => {
      throw new ApiError(502, "x", false, { code: "provider_error" });
    };
    await openChat();
    await attach(pickPhoto, "Tirar foto", image("falhou.jpg"));
    await type("oi");
    await screen.findByLabelText("Remover anexo falhou.jpg");
    await fireEvent.press(sendButton());
    await screen.findByText("Não enviada");
    await fireEvent.press(button("Voltar"));
    await waitFor(() => expect(deletes()).toEqual(["/files/f1"]));
  });

  test("Voltar depois de a resposta chegar nao apaga nada (os anexos sao da mensagem)", async () => {
    await openChat();
    await attach(pickPhoto, "Tirar foto", image("usado.jpg"));
    await type("oi");
    await screen.findByLabelText("Remover anexo usado.jpg");
    await fireEvent.press(sendButton());
    await screen.findByText("Resposta 1");
    await fireEvent.press(button("Voltar"));
    expect(deletes()).toEqual([]);
  });
});

// --- anexos x reenvio --------------------------------------------------------------------------

const VERIFYING = "Verificando se a mensagem chegou…";
const advance = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));

describe("anexos sobrevivem ao reenvio sem novo upload", () => {
  test("falha clara: Tentar de novo reusa os MESMOS file_ids, sem subir nem apagar nada", async () => {
    let attempt = 0;
    onSend = async (body) => {
      attempt += 1;
      if (attempt === 1) throw new ApiError(502, "Erro do provedor", false, { code: "provider_error" });
      return saveAndAnswer(body);
    };
    await openChat();
    await attach(pickPhoto, "Tirar foto", image("prova.jpg"));
    await type("Confira");
    await screen.findByLabelText("Remover anexo prova.jpg");
    await fireEvent.press(sendButton());
    expect(await screen.findByText("Não enviada")).toBeTruthy();
    // O anexo aparece na bolha que falhou e saiu da bandeja (e nao vai ser apagado).
    expect(screen.getByText("1 imagem anexada")).toBeTruthy();
    expect(screen.queryByLabelText("Remover anexo prova.jpg")).toBeNull();

    await fireEvent.press(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Resposta 1")).toBeTruthy();
    expect(sendsOf()).toHaveLength(2);
    expect(sendsOf()[1]).toEqual(sendsOf()[0]);
    expect(sendsOf()[1].file_ids).toEqual(["f1"]);
    expect(uploads()).toHaveLength(1);
    expect(deletes()).toEqual([]);
    expect(stored.filter((m) => m.role === "user")).toHaveLength(1);
  });

  describe("falha incerta (janela de verificacao)", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test("a rede cai, o servidor grava 20 s depois: confirma sozinho, mensagem so com anexo, sem reenvio nem upload", async () => {
      onSend = async (body) => {
        setTimeout(() => saveAndAnswer(body), 20_000);
        throw LOST;
      };
      await openChat();
      await attach(pickPhoto, "Tirar foto", image("so.jpg"));
      await screen.findByLabelText("Remover anexo so.jpg");
      await fireEvent.press(sendButton()); // sem texto: so o anexo
      expect(await screen.findByText(VERIFYING)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
      await advance(25_000);
      expect(await screen.findByText("Resposta 1")).toBeTruthy();
      expect(sendsOf()).toHaveLength(1);
      expect(uploads()).toHaveLength(1);
      expect(deletes()).toEqual([]);
      expect(stored.filter((m) => m.role === "user")).toHaveLength(1);
    });

    test("a janela fecha sem a mensagem: o reenvio usa os mesmos file_ids e grava uma vez so", async () => {
      let attempt = 0;
      onSend = async (body) => {
        attempt += 1;
        if (attempt === 1) throw LOST; // nunca chegou
        return saveAndAnswer(body);
      };
      await openChat();
      await attach(pickPhoto, "Tirar foto", image("a.jpg"));
      await attach(pickPdf, "Anexar PDF", pdf("b.pdf"), "application/pdf");
      await type("Resolva");
      await screen.findByLabelText("Remover anexo b.pdf");
      await fireEvent.press(sendButton());
      expect(await screen.findByText(VERIFYING)).toBeTruthy();
      await advance(131_000);
      expect(await screen.findByText("Não enviada")).toBeTruthy();
      await fireEvent.press(screen.getByRole("button", { name: "Tentar de novo" }));
      expect(await screen.findByText("Resposta 1")).toBeTruthy();
      expect(sendsOf().map((b) => b.file_ids)).toEqual([["f1", "f2"], ["f1", "f2"]]);
      expect(uploads()).toHaveLength(2);
      expect(deletes()).toEqual([]);
      expect(stored.filter((m) => m.role === "user")).toHaveLength(1);
    });

    test("mensagem gravada com OUTROS anexos nao conta como entregue", async () => {
      // O servidor tem uma mensagem de mesmo texto e posicao, mas com um arquivo diferente.
      stored = [];
      onSend = async () => {
        stored.push(
          tutorMessage({ id: "x1", role: "user", content: "igual", files: [{ id: "outro", mime: "image/jpeg" }] }),
          tutorMessage({ id: "x2", role: "assistant", content: "r", ai_generated: true }),
        );
        throw LOST;
      };
      await openChat();
      await attach(pickPhoto, "Tirar foto", image("meu.jpg"));
      await type("igual");
      await screen.findByLabelText("Remover anexo meu.jpg");
      await fireEvent.press(sendButton());
      expect(await screen.findByText(VERIFYING)).toBeTruthy();
      await advance(131_000);
      expect(await screen.findByText("Não enviada")).toBeTruthy();
    });
  });

  test("Editar mensagem devolve texto E anexos a bandeja, sem apagar os arquivos", async () => {
    onSend = async () => {
      throw new ApiError(502, "Erro do provedor", false, { code: "provider_error" });
    };
    await openChat();
    await attach(pickPhoto, "Tirar foto", image("volta.jpg"));
    await type("meu texto");
    await screen.findByLabelText("Remover anexo volta.jpg");
    await fireEvent.press(sendButton());
    await screen.findByText("Não enviada");
    await fireEvent.press(screen.getByRole("button", { name: "Editar mensagem" }));
    expect(await screen.findByLabelText("Remover anexo volta.jpg")).toBeTruthy();
    expect(field().props.value).toBe("meu texto");
    expect(deletes()).toEqual([]);
    // Agora removê-lo da bandeja (nao foi usado por nenhuma mensagem) apaga no servidor.
    await fireEvent.press(screen.getByLabelText("Remover anexo volta.jpg"));
    await waitFor(() => expect(deletes()).toEqual(["/files/f1"]));
  });

  test("cota estourada devolve o texto e os anexos ao campo", async () => {
    onSend = async () => {
      throw new ApiError(429, "cota", false, { code: "quota_exceeded", which: "daily_chat", used: 40, limit: 40 });
    };
    await openChat();
    await attach(pickPhoto, "Tirar foto", image("cota.jpg"));
    await type("pergunta");
    await screen.findByLabelText("Remover anexo cota.jpg");
    await fireEvent.press(sendButton());
    expect(await screen.findByText(/Você usou 40 de 40/)).toBeTruthy();
    expect(await screen.findByLabelText("Remover anexo cota.jpg")).toBeTruthy();
    expect(field().props.value).toBe("pergunta");
    expect(deletes()).toEqual([]);
  });

  test("anexo recusado pelo servidor explica o motivo (sem o texto cru do servidor)", async () => {
    onSend = async () => {
      throw new ApiError(422, "imagem grande demais para análise");
    };
    await openChat();
    await attach(pickPhoto, "Tirar foto", image("x.jpg"));
    await type("oi");
    await screen.findByLabelText("Remover anexo x.jpg");
    await fireEvent.press(sendButton());
    expect(await screen.findByText(/mais de 5 MB/)).toBeTruthy();
    expect(screen.queryByText("imagem grande demais para análise")).toBeNull();
  });

  test("anexo ja usado em outra mensagem (409) nao vira 'conversa cheia'", async () => {
    onSend = async () => {
      throw new ApiError(409, "Arquivo em uso");
    };
    await openChat();
    await attach(pickPhoto, "Tirar foto", image("usado.jpg"));
    await type("oi");
    await screen.findByLabelText("Remover anexo usado.jpg");
    await fireEvent.press(sendButton());
    expect(await screen.findByText(/anexos já foi usado/)).toBeTruthy();
    expect(screen.queryByText(/limite de mensagens/)).toBeNull();
  });

  test("PDF que so foi lido em parte avisa na resposta", async () => {
    onSend = async (body) => ({ ...saveAndAnswer(body), pdf_truncated: true });
    await openChat();
    await attach(pickPdf, "Anexar PDF", pdf("longo.pdf"), "application/pdf");
    await type("resuma");
    await screen.findByLabelText("Remover anexo longo.pdf");
    await fireEvent.press(sendButton());
    expect(await screen.findByText(/Só o começo do PDF foi lido/)).toBeTruthy();
  });
});

// --- anexos que nao foram enviados: sair da tela ------------------------------------------------

describe("sair da tela com anexos ainda nao enviados", () => {
  /** Abre a conversa `to` (a tela anterior ja saiu): outra tela do Tutor montando. */
  async function openOther(to: string) {
    mockRouteId = to;
    const view = await renderScreen(<TutorChatScreen />);
    await screen.findByLabelText("Escreva sua pergunta");
    return view;
  }

  test("sair sem passar pelo botao (voltar do sistema) guarda a bandeja e reabrir a devolve, sem apagar", async () => {
    const first = await openChat();
    await attach(pickPhoto, "Tirar foto", image("fica.jpg"));
    await screen.findByLabelText("Remover anexo fica.jpg");
    await first.unmount(); // o botao Voltar da tela NAO foi tocado
    expect(deletes()).toEqual([]);

    await openChat();
    expect(await screen.findByLabelText("Remover anexo fica.jpg")).toBeTruthy();
    expect(deletes()).toEqual([]);
    await type("agora sim");
    await fireEvent.press(sendButton());
    expect(await screen.findByText("Resposta 1")).toBeTruthy();
    expect(sendsOf()[0].file_ids).toEqual(["f1"]); // o mesmo arquivo que ja estava no servidor
    expect(uploads()).toHaveLength(1);
  });

  test("a bandeja de uma conversa abandonada nao fica vazando: abrir OUTRA conversa apaga os arquivos dela", async () => {
    const first = await openChat();
    await attach(pickPhoto, "Tirar foto", image("a.jpg"));
    await attach(pickPhoto, "Tirar foto", image("b.jpg"));
    await screen.findByLabelText("Remover anexo b.jpg");
    await first.unmount();
    expect(deletes()).toEqual([]); // ainda pode ser reaberta

    await openOther("c2");
    await waitFor(() => expect(deletes().sort()).toEqual(["/files/f1", "/files/f2"]));
    expect(screen.queryByLabelText("Remover anexo a.jpg")).toBeNull();
  });

  test("arquivo que foi na mensagem nunca e apagado, nem ao sair e abrir outra conversa", async () => {
    const first = await openChat();
    await attach(pickPhoto, "Tirar foto", image("enviada.jpg"));
    await type("oi");
    await screen.findByLabelText("Remover anexo enviada.jpg");
    await fireEvent.press(sendButton());
    await screen.findByText("Resposta 1");
    await first.unmount();
    await openOther("c2");
    await act(async () => {});
    expect(deletes()).toEqual([]);
  });

  test("uma conversa que continua aberta nao perde a bandeja quando outra abre", async () => {
    const first = await openChat();
    await attach(pickPhoto, "Tirar foto", image("viva.jpg"));
    await screen.findByLabelText("Remover anexo viva.jpg");
    await openOther("c2");
    await act(async () => {});
    expect(deletes()).toEqual([]);
    expect(first.getByLabelText("Remover anexo viva.jpg")).toBeTruthy(); // continua na tela da conversa 1
  });

  test("mensagem que falhou com anexos e a tela some: os anexos voltam a bandeja ao reabrir", async () => {
    onSend = async () => {
      throw new ApiError(502, "x", false, { code: "provider_error" });
    };
    const first = await openChat();
    await attach(pickPhoto, "Tirar foto", image("falhou.jpg"));
    await type("oi");
    await screen.findByLabelText("Remover anexo falhou.jpg");
    await fireEvent.press(sendButton());
    await screen.findByText("Não enviada");
    await first.unmount();
    expect(deletes()).toEqual([]);
    onSend = async (body) => saveAndAnswer(body);
    await openChat();
    expect(await screen.findByLabelText("Remover anexo falhou.jpg")).toBeTruthy();
  });
});

describe("chaves dos anexos restaurados", () => {
  test("rascunho restaurado + arquivo novo: remover um nao mexe no outro e file_ids nao repete", async () => {
    // O rascunho guardado ao sair (termos revogados) traz o item com a chave que ele tinha na tela anterior.
    const old: AttachmentItem = {
      key: "anexo-1",
      picked: { uri: "file:///velho.jpg", name: "velho.jpg", mimeType: "image/jpeg" },
      name: "velho.jpg",
      mime: "image/jpeg",
      status: "done",
      fileId: "velho",
    };
    saveDraft("c1", "", [old]);
    await openChat();
    expect(await screen.findByLabelText("Remover anexo velho.jpg")).toBeTruthy();
    await attach(pickPhoto, "Tirar foto", image("novo.jpg"));
    await screen.findByLabelText("Remover anexo novo.jpg");
    // Os dois estao na bandeja, cada um com o seu arquivo.
    expect(screen.getByLabelText("Remover anexo velho.jpg")).toBeTruthy();

    await fireEvent.press(screen.getByLabelText("Remover anexo velho.jpg"));
    await waitFor(() => expect(deletes()).toEqual(["/files/velho"]));
    expect(screen.getByLabelText("Remover anexo novo.jpg")).toBeTruthy();
    await fireEvent.press(sendButton());
    expect(await screen.findByText("Resposta 1")).toBeTruthy();
    expect(sendsOf()[0].file_ids).toEqual(["f1"]);
  });

  test("os dois juntos: file_ids leva cada id uma vez so", async () => {
    const old: AttachmentItem = {
      key: "anexo-1",
      picked: { uri: "file:///velho.jpg", name: "velho.jpg", mimeType: "image/jpeg" },
      name: "velho.jpg",
      mime: "image/jpeg",
      status: "done",
      fileId: "velho",
    };
    saveDraft("c1", "", [old]);
    await openChat();
    await attach(pickPhoto, "Tirar foto", image("novo.jpg"));
    await screen.findByLabelText("Remover anexo novo.jpg");
    await fireEvent.press(sendButton());
    expect(await screen.findByText("Resposta 1")).toBeTruthy();
    expect(sendsOf()[0].file_ids).toEqual(["velho", "f1"]);
  });
});

// --- contexto ----------------------------------------------------------------------------------

describe("contexto: materia, material de apoio e historico", () => {
  test("a lista de materiais so tem nota e PDF da materia da conversa, e escolhe no maximo 3", async () => {
    conv = { subject_id: "s1" };
    materials = [
      material({ id: "n1", kind: "note", title: "Resumo de óptica" }),
      material({ id: "n2", kind: "note", title: "Lista 1" }),
      material({ id: "p1", kind: "pdf", title: "Apostila", file_id: "x" }),
      material({ id: "n3", kind: "note", title: "Lista 2" }),
      material({ id: "l1", kind: "link", title: "Vídeo", url: "https://x.com" }),
      material({ id: "i1", kind: "image", title: "Foto do quadro", file_id: "y" }),
      material({ id: "mm", kind: "mindmap", title: "Mapa gerado" } as Partial<Material>),
      material({ id: "ex", kind: "exercises", title: "Exercícios gerados" } as Partial<Material>),
    ];
    await openChat();
    await fireEvent.press(await screen.findByRole("button", { name: /Material de apoio/ }));
    expect(await screen.findByLabelText("Material Resumo de óptica")).toBeTruthy();
    expect(screen.getByLabelText("Material Apostila")).toBeTruthy();
    for (const hidden of ["Vídeo", "Foto do quadro", "Mapa gerado", "Exercícios gerados"]) {
      expect(screen.queryByLabelText(`Material ${hidden}`)).toBeNull();
    }
    // A consulta e da materia da conversa.
    expect(apiMock.mock.calls.some(([p]) => String(p).startsWith("/materials?subject_id=s1"))).toBe(true);

    for (const title of ["Resumo de óptica", "Lista 1", "Apostila"]) {
      await fireEvent.press(screen.getByLabelText(`Material ${title}`));
    }
    expect(screen.getByText("3 de 3 materiais")).toBeTruthy();
    // O quarto nao entra: fica desligado e diz o limite.
    expect(isDisabled(screen.getByLabelText("Material Lista 2"))).toBe(true);
    await fireEvent.press(screen.getByLabelText("Material Lista 2"));
    expect(screen.getByText("3 de 3 materiais")).toBeTruthy();
    expect(screen.getByText(/No máximo 3 materiais/)).toBeTruthy();

    // Tirar um libera a vaga, e o envio leva os ids escolhidos.
    await fireEvent.press(screen.getByLabelText("Material Lista 1"));
    await fireEvent.press(screen.getByLabelText("Material Lista 2"));
    await type("Use meu material");
    await fireEvent.press(sendButton());
    expect(await screen.findByText("Resposta 1")).toBeTruthy();
    expect(sendsOf()[0].material_ids).toEqual(["n1", "p1", "n3"]);
  });

  test("sem materia na conversa nao ha material de apoio e o app explica por que", async () => {
    conv = { subject_id: null };
    await openChat();
    expect(maybeButton(/Material de apoio/)).toBeNull();
    expect(apiMock.mock.calls.some(([p]) => String(p).startsWith("/materials"))).toBe(false);
    expect(screen.getByText(/Escolha uma matéria ao abrir a conversa/)).toBeTruthy();
  });

  test("o seletor de materia da lista define a materia da conversa criada", async () => {
    await renderScreen(<TutorListScreen />);
    await fireEvent.press(await screen.findByLabelText("Matéria Física"));
    await fireEvent.press(button("Nova conversa"));
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/ia/tutor/c9"));
    const create = apiMock.mock.calls.find(([p, i]) => p === "/ai/conversations" && i?.method === "POST")!;
    expect(create[1].body).toEqual({ subject_id: "s1" });
  });

  test("sem escolher materia a conversa nasce sem materia (e 'Sem matéria' vem marcado)", async () => {
    await renderScreen(<TutorListScreen />);
    await screen.findByLabelText("Matéria Física");
    expect(screen.getByLabelText("Sem matéria").props.accessibilityState.selected).toBe(true);
    await fireEvent.press(button("Nova conversa"));
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalled());
    const create = apiMock.mock.calls.find(([p, i]) => p === "/ai/conversations" && i?.method === "POST")!;
    expect(create[1].body).toEqual({});
  });

  test("a conversa mostra a materia escolhida", async () => {
    conv = { subject_id: "s2" };
    await openChat();
    expect(await screen.findByText("Matéria: Química")).toBeTruthy();
  });

  test("o historico so e oferecido quando o consentimento tem use_history ligado", async () => {
    conv = { subject_id: "s1" };
    consentState = consent({ use_history: true });
    const on = await openChat();
    expect(await screen.findByText(/seu histórico de erros/i)).toBeTruthy();
    await fireEvent.press(button("Ajustar em Privacidade"));
    expect(mockRouter.push).toHaveBeenCalledWith("/ia/privacidade");
    await on.unmount();

    consentState = consent({ use_history: false });
    await openChat();
    await screen.findByText("Matéria: Física");
    expect(screen.queryByText(/seu histórico de erros/i)).toBeNull();
  });

  test("menor restrito (sem como ligar o historico) nunca ve a opcao", async () => {
    conv = { subject_id: "s1" };
    me = makeMe({ is_restricted_minor: true, birth_date: "2012-01-01" });
    consentState = consent({ use_history: false, can_use_history: false });
    await openChat();
    await screen.findByText("Matéria: Física");
    expect(screen.queryByText(/seu histórico de erros/i)).toBeNull();
  });
});

// --- salvar na materia e compartilhar ----------------------------------------------------------

const answered = () => [
  tutorMessage({ id: "u1", role: "user", content: "Explique Snell" }),
  tutorMessage({ id: "a1", role: "assistant", content: "A lei de Snell relaciona os ângulos.", ai_generated: true }),
];

describe("acoes da resposta: salvar e compartilhar", () => {
  test("Salvar na materia usa a folha da Rede, grava a nota e a biblioteca da materia e relida", async () => {
    const view = await openChat({ messages: answered() });
    const key = ["materials", "s1", null, ""];
    view.client.setQueryData(key, []);
    await fireEvent.press(button("Salvar resposta na matéria"));
    await fireEvent.press(await screen.findByLabelText("Salvar em Física"));
    const save = apiMock.mock.calls.find(([p]) => p === "/ai/messages/a1/save-to-subject")!;
    expect(save[1]).toMatchObject({ method: "POST", body: { subject_id: "s1" } });
    expect(await screen.findByText("Salvo em Física")).toBeTruthy();
    // A aba Materiais da materia vai reler (a nota apareceria la): a consulta em cache foi invalidada.
    expect(view.client.getQueryState(key)?.isInvalidated).toBe(true);
  });

  test("salvar de novo na mesma materia mostra 'Já salvo'", async () => {
    onSave = async () => {
      throw new ApiError(409, "Esta resposta já está nesta matéria");
    };
    await openChat({ messages: answered() });
    await fireEvent.press(button("Salvar resposta na matéria"));
    await fireEvent.press(await screen.findByLabelText("Salvar em Física"));
    expect(await screen.findByText("Já salvo nesta matéria")).toBeTruthy();
    expect(screen.queryByText("Salvo em Física")).toBeNull();
  });

  test("Compartilhar abre o compositor da Rede por OUTRA aba (withAnchor) levando o id da resposta", async () => {
    await openChat({ messages: answered() });
    await fireEvent.press(button("Compartilhar na Rede"));
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
    expect(mockRouter.push).toHaveBeenCalledWith("/rede/novo?aiMessageId=a1", { withAnchor: true });
  });

  test("so a resposta da IA tem acoes; a pergunta do aluno e a mensagem que falhou nao", async () => {
    onSend = async () => {
      throw new ApiError(502, "x", false, { code: "provider_error" });
    };
    await openChat();
    expect(maybeButton("Compartilhar na Rede")).toBeNull();
    await type("pergunta");
    await fireEvent.press(sendButton());
    await screen.findByText("Não enviada");
    expect(maybeButton("Compartilhar na Rede")).toBeNull();
    expect(maybeButton("Salvar resposta na matéria")).toBeNull();
  });

  test("a pergunta do aluno nunca tem Salvar nem Compartilhar", async () => {
    await openChat({ messages: answered() });
    expect(screen.getAllByRole("button", { name: "Compartilhar na Rede" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Salvar resposta na matéria" })).toHaveLength(1);
  });

  test("menor restrito: sem Compartilhar e com o aviso que explica", async () => {
    me = makeMe({ is_restricted_minor: true, birth_date: "2012-01-01" });
    await openChat({ messages: answered() });
    await screen.findByText(/Para publicar, comentar e seguir/);
    expect(maybeButton("Compartilhar na Rede")).toBeNull();
    // Salvar na propria biblioteca continua livre.
    expect(button("Salvar resposta na matéria")).toBeTruthy();
  });

  test("perfil privado (o padrao de quem acabou de entrar): sem Compartilhar, com a explicacao e o caminho", async () => {
    me = makeMe({ profile_visibility: "private" }); // adulto, com username, mas privado: `canPublish` falso
    await openChat({ messages: answered() });
    expect(await screen.findByText(PRIVATE_PROFILE_TEXT)).toBeTruthy();
    expect(maybeButton("Compartilhar na Rede")).toBeNull();
    expect(screen.queryByText(/Para publicar, comentar e seguir/)).toBeNull(); // nao e menor nem sem username
    await fireEvent.press(button("Editar perfil"));
    expect(mockRouter.push).toHaveBeenCalledWith("/voce/editar-perfil", { withAnchor: true });
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
  });

  test("perfil so para seguidores ja pode publicar: Compartilhar aparece e nao ha aviso", async () => {
    me = makeMe({ profile_visibility: "followers" });
    await openChat({ messages: answered() });
    expect(await screen.findByRole("button", { name: "Compartilhar na Rede" })).toBeTruthy();
    expect(screen.queryByText(PRIVATE_PROFILE_TEXT)).toBeNull();
  });

  test("o aviso leva a editar o perfil pela aba Voce (withAnchor)", async () => {
    me = makeMe({ is_restricted_minor: true, birth_date: "2012-01-01" });
    await openChat({ messages: answered() });
    await fireEvent.press(await screen.findByRole("button", { name: "Editar perfil" }));
    expect(mockRouter.push).toHaveBeenCalledWith("/voce/editar-perfil", { withAnchor: true });
  });

  test("sem nome de usuario: sem Compartilhar e com o aviso", async () => {
    me = makeMe({ username: null });
    await openChat({ messages: answered() });
    await screen.findByText(/escolha um nome de usuário/);
    expect(maybeButton("Compartilhar na Rede")).toBeNull();
  });

  test("quem pode participar nao ve o aviso de restricao", async () => {
    await openChat({ messages: answered() });
    await screen.findByLabelText("Compartilhar na Rede");
    expect(screen.queryByText(/Para publicar, comentar e seguir/)).toBeNull();
  });

  test("texto da IA com HTML aparece como texto puro, tambem com os botoes", async () => {
    await openChat({
      messages: [
        tutorMessage({ id: "u1", role: "user", content: "oi" }),
        tutorMessage({ id: "a1", role: "assistant", content: "<script>alert(1)</script> **x**", ai_generated: true }),
      ],
    });
    expect(screen.getByText("<script>alert(1)</script> **x**")).toBeTruthy();
    expect(screen.getByText("Gerado por IA")).toBeTruthy();
  });
});
