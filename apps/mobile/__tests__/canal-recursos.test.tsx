import { act, fireEvent, screen, within } from "@testing-library/react-native";
import * as WebBrowser from "expo-web-browser";

import CanalScreen from "@/app/(tabs)/comunidades/[id]/canal/[channelId]";
import { ApiError, api, getAccessToken } from "@/api/client";
import type { CommunityDetail, Me, MemberOut, MessageIn, MessageOut, Role } from "@/api/types";
import { insertMention, mentionAt } from "@/features/comunidades/mentions";
import { SaveToSubjectSheet } from "@/features/rede/SaveToSubjectSheet";
import * as upload from "@/lib/upload";

import { installFakeWebSocket } from "../__mocks__/fakeWebSocket";
import { renderScreen } from "./helpers/render";

const mockRouter = { replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
jest.mock("expo-router", () => {
  const React = require("react");
  return {
    useRouter: () => mockRouter,
    useLocalSearchParams: () => ({ id: "k1", channelId: "c1" }),
    useFocusEffect: (effect: () => void | (() => void)) => React.useEffect(effect, [effect]),
  };
});
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn(async () => ({})) }));
jest.mock("@/api/client", () => ({
  ...jest.requireActual("@/api/client"),
  api: jest.fn(),
  getAccessToken: jest.fn(),
  renewAccessToken: jest.fn(),
}));
jest.mock("@/lib/upload", () => ({
  ...jest.requireActual("@/lib/upload"),
  pickImage: jest.fn(),
  pickPdf: jest.fn(),
}));

const apiMock = api as jest.Mock;
const pickImage = upload.pickImage as jest.Mock;
const pickPdf = upload.pickPdf as jest.Mock;
const SCRIPT = "<script>alert(1)</script>";
const PDF = { uri: "file:///a.pdf", name: "lista.pdf", mimeType: "application/pdf" };
const PNG = { uri: "file:///a.png", name: "quadro.png", mimeType: "image/png" };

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
const minor = () => me({ is_restricted_minor: true, birth_date: "2012-01-01", profile_visibility: "private" });
const community = (over: Partial<CommunityDetail> = {}): CommunityDetail => ({
  id: "k1",
  name: "ENEM 2027",
  description: null,
  category: "enem",
  visibility: "private",
  join_policy: "invite",
  image_file_id: null,
  member_count: 12,
  my_role: "member",
  my_status: "active",
  channels: [{ id: "c1", name: "geral", topic: null, visibility: "public" }],
  ...over,
});
const privateChannel = { channels: [{ id: "c1", name: "geral", topic: null, visibility: "private" as const }] };

const BIA = { id: "u2", username: "bia", display_name: "Bia Lima", avatar_file_id: null };
const CAIO = { id: "u3", username: "caio", display_name: "Caio", avatar_file_id: null };
const ANA = { id: "u1", username: "ana", display_name: "Ana", avatar_file_id: null };
const at = (minute: number) => new Date(Date.UTC(2026, 11, 20, 10, minute)).toISOString();
const message = (n: number, over: Partial<MessageOut> = {}): MessageOut => ({
  id: `m${n}`,
  channel_id: "c1",
  author: BIA,
  body: `msg ${n}`,
  created_at: at(n),
  attachments: [],
  reply_to: null,
  question: null,
  mentions: [],
  mentions_me: false,
  reactions: {},
  my_reactions: [],
  status: "ok",
  ...over,
});
const member = (username: string, role: Role = "member", over: Partial<MemberOut> = {}): MemberOut => ({
  id: `id-${username}`,
  username,
  display_name: null,
  avatar_file_id: null,
  role,
  joined_at: at(0),
  ...over,
});

const QUESTION = { id: "q1", statement: "Quanto é 2+2?", subject_name: "Matemática" };

type World = {
  me: Me;
  detail: CommunityDetail;
  messages: MessageOut[];
  /** Respostas de `POST /files`, na ordem. Um arquivo vira `{ id, mime }`. */
  uploads: ({ id: string; mime: string } | Error | Promise<{ id: string; mime: string }>)[];
  sendError: Error | null;
  members: MemberOut[][] | Error;
  channelMembers: MemberOut[];
  saveError: Error | null;
  deleteError: Error | null;
};
let world: World;

function serve(over: Partial<World> = {}) {
  world = {
    me: me(),
    detail: community(),
    messages: [message(2), message(1)],
    uploads: [],
    sendError: null,
    members: [[]],
    channelMembers: [],
    saveError: null,
    deleteError: null,
    ...over,
  };
  let next = 40;
  const mimes = new Map<string, string>();
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? "GET";
    const route = `${method} ${path}`;
    if (route === "GET /me") return world.me;
    if (route === "GET /communities/k1") return world.detail;
    if (route === "GET /channels/c1/messages") return { items: world.messages, next_cursor: null };
    if (route === "GET /channels/c1/members") return { items: world.channelMembers, public: false };
    if (path.startsWith("/communities/k1/members")) {
      if (world.members instanceof Error) throw world.members;
      const page = Number(/cursor=(\d+)/.exec(path)?.[1] ?? 0);
      return { items: world.members[page], next_cursor: page + 1 < world.members.length ? String(page + 1) : null };
    }
    if (route === "POST /channels/c1/messages") {
      if (world.sendError) throw world.sendError;
      const body = init!.body as MessageIn;
      const sent = message(next++, {
        author: ANA,
        body: body.body ?? null,
        attachments: (body.attachment_file_ids ?? []).map((file_id, position) => ({
          file_id,
          position,
          mime: mimes.get(file_id)!,
        })),
        question: body.question_id ? { ...QUESTION, id: body.question_id } : null,
      });
      world.messages = [sent, ...world.messages];
      return sent;
    }
    if (route === "POST /files") {
      const result = await world.uploads.shift();
      if (!result || result instanceof Error) throw result ?? new Error("sem resposta de upload");
      mimes.set(result.id, result.mime);
      return { ...result, size_bytes: 1 };
    }
    if (method === "DELETE" && path.startsWith("/files/")) return undefined;
    if (/^\/files\/.+\/link$/.test(path)) return { path: `/signed${path}?sig=x`, expires_in: 300 };
    if (path.startsWith("/search?")) {
      return {
        users: [],
        posts: [],
        subjects: [],
        topics: [],
        questions: [{ id: "q1", topic_id: "t1", statement_excerpt: QUESTION.statement, subject_name: "Matemática" }],
      };
    }
    if (route === "GET /learn/subjects") return [{ subject_id: "s-mat", name: "Matemática" }];
    if (/save-to-subject$/.test(path)) {
      if (world.saveError) throw world.saveError;
      return [{ id: "mat1" }];
    }
    if (route === "POST /reports") return { status: "received" };
    if (path.startsWith("/blocks/")) {
      world.messages = world.messages.filter((m) => `/blocks/${m.author.id}` !== path);
      return undefined;
    }
    if (/^\/messages\/[^/]+$/.test(path) && method === "DELETE") {
      if (world.deleteError) throw world.deleteError;
      world.messages = world.messages.filter((m) => `/messages/${m.id}` !== path);
      return undefined;
    }
    if (/^\/messages\/.+\/reactions\//.test(path)) return { reactions: { like: 1 }, my_reactions: ["like"] };
    throw new Error(`rota inesperada ${route}`);
  });
}

const tick = (ms = 0) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
const calls = (method: string, path: string) =>
  apiMock.mock.calls.filter(([p, i]) => p === path && (i?.method ?? "GET") === method);
const posts = () => calls("POST", "/channels/c1/messages");
const deletedFiles = () =>
  apiMock.mock.calls.filter(([p, i]) => p.startsWith("/files/") && i?.method === "DELETE").map(([p]) => p);
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const noButton = (name: string | RegExp) => expect(screen.queryByRole("button", { name })).toBeNull();
const press = async (name: string | RegExp) => {
  await fireEvent.press(button(name));
  await tick(1);
  await tick(1);
};
const isDisabled = (name: string) => button(name).props.accessibilityState?.disabled === true;
const type = async (text: string) => {
  await fireEvent.changeText(screen.getByLabelText("Escreva uma mensagem"), text);
  await tick(1);
  await tick(1);
};
const EXTRAS = "Anexar arquivo ou compartilhar questão";
const openMenu = (text = "msg 1") => press(new RegExp(`^Opções da mensagem de .*: ${text}$`));

async function show(opts?: Parameters<typeof renderScreen>[1]) {
  const view = await renderScreen(<CanalScreen />, opts);
  await tick(1);
  await tick(1);
  return view;
}
async function attachPdf() {
  await press("Anexar PDF");
}
async function pickQuestion() {
  await press("Compartilhar questão");
  await fireEvent.changeText(screen.getByLabelText("Buscar questão no catálogo"), "quanto");
  await tick(400);
  await tick(1);
  await press(QUESTION.statement);
}

let uninstall: () => void;
let consoleError: jest.SpyInstance;
let consoleWarn: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers({ now: Date.UTC(2026, 11, 20, 12) });
  uninstall = installFakeWebSocket();
  apiMock.mockReset();
  (getAccessToken as jest.Mock).mockReset().mockResolvedValue("tok-1");
  pickPdf.mockReset().mockResolvedValue(PDF);
  pickImage.mockReset().mockResolvedValue(PNG);
  (WebBrowser.openBrowserAsync as jest.Mock).mockClear();
  Object.values(mockRouter).forEach((fn) => fn.mockClear());
  consoleError = jest.spyOn(console, "error");
  consoleWarn = jest.spyOn(console, "warn");
});
afterEach(async () => {
  expect(consoleError.mock.calls).toEqual([]);
  expect(consoleWarn.mock.calls).toEqual([]);
  jest.restoreAllMocks();
  uninstall();
  await act(async () => jest.clearAllTimers());
  jest.useRealTimers();
});

// --- anexos ----------------------------------------------------------------------------------------

describe("anexos", () => {
  test("PDF: sobe na hora, vai sem texto e aparece na bolha com Abrir", async () => {
    serve({ uploads: [{ id: "f1", mime: "application/pdf" }] });
    await show();
    await press(EXTRAS);
    expect(screen.getByText("Anexos (até 4)")).toBeTruthy();
    await attachPdf();
    expect(screen.getByText("lista.pdf")).toBeTruthy();
    expect(isDisabled("Enviar")).toBe(false);
    await press("Enviar");
    expect(posts()[0][1].body).toEqual({ attachment_file_ids: ["f1"] });
    expect(screen.queryByText("lista.pdf")).toBeNull(); // saiu do campo
    expect(deletedFiles()).toEqual([]);
    await press("Abrir PDF");
    expect(calls("GET", "/files/f1/link")).toHaveLength(1);
    expect((WebBrowser.openBrowserAsync as jest.Mock).mock.calls[0][0]).toMatch(/\/signed\/files\/f1\/link/);
  });

  test("imagem para adulto: aparece na bolha e o toque a abre inteira", async () => {
    serve({ uploads: [{ id: "i1", mime: "image/png" }] });
    await show();
    await press(EXTRAS);
    await press("Anexar imagem");
    await type("o quadro");
    await press("Enviar");
    expect(posts()[0][1].body).toEqual({ body: "o quadro", attachment_file_ids: ["i1"] });
    await tick(1);
    await fireEvent.press(screen.getByRole("imagebutton", { name: "Abrir imagem 1 de 1 da mensagem de Ana" }));
    await tick(1);
    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledTimes(1);
  });

  test("menor restrito só tem PDF: nenhuma opção de imagem", async () => {
    serve({ me: minor(), uploads: [{ id: "f1", mime: "application/pdf" }] });
    await show();
    await press(EXTRAS);
    expect(button("Anexar PDF")).toBeTruthy();
    expect(screen.queryByText(/imagem|foto|galeria|câmera/i)).toBeNull();
    noButton(/imagem|foto|galeria|câmera/i);
    await attachPdf();
    await press("Enviar");
    expect(posts()).toHaveLength(1);
  });

  test("remover antes de enviar apaga o arquivo", async () => {
    serve({ uploads: [{ id: "f1", mime: "application/pdf" }] });
    await show();
    await press(EXTRAS);
    await attachPdf();
    await press("Remover anexo lista.pdf");
    expect(deletedFiles()).toEqual(["/files/f1"]);
    expect(isDisabled("Enviar")).toBe(true);
  });

  test("durante o envio do arquivo não dá para enviar a mensagem", async () => {
    let done!: (f: { id: string; mime: string }) => void;
    serve({ uploads: [new Promise((r) => (done = r))] });
    await show();
    await type("oi");
    await press(EXTRAS);
    await attachPdf();
    expect(screen.getByText("Enviando…")).toBeTruthy();
    expect(isDisabled("Enviar")).toBe(true);
    await act(async () => done({ id: "f1", mime: "application/pdf" }));
    await tick(1);
    expect(isDisabled("Enviar")).toBe(false);
  });

  test("arquivo que falhou: diz o motivo, impede o envio e dá para tentar de novo", async () => {
    serve({ uploads: [new ApiError(413, "x"), { id: "f1", mime: "application/pdf" }] });
    await show();
    await type("oi");
    await press(EXTRAS);
    await attachPdf();
    expect(screen.getByText("Falhou: Arquivo maior que 10 MB.")).toBeTruthy();
    expect(isDisabled("Enviar")).toBe(true);
    expect(screen.getByText("Tente de novo ou remova o anexo que falhou.")).toBeTruthy();
    await press("Tentar de novo: lista.pdf");
    expect(isDisabled("Enviar")).toBe(false);
  });

  test("no máximo 4", async () => {
    serve({ uploads: [1, 2, 3, 4].map((n) => ({ id: `f${n}`, mime: "application/pdf" })) });
    await show();
    await press(EXTRAS);
    for (let i = 0; i < 4; i++) await attachPdf();
    expect(screen.getByText("Máximo de 4 anexos")).toBeTruthy();
    expect(isDisabled("Anexar PDF")).toBe(true);
  });

  test("envio que falha guarda os anexos: tentar de novo usa os mesmos arquivos", async () => {
    serve({ uploads: [{ id: "f1", mime: "application/pdf" }], sendError: new ApiError(429, "Aguarde") });
    await show();
    await press(EXTRAS);
    await attachPdf();
    await press("Enviar");
    expect(screen.getByText("Não enviada")).toBeTruthy();
    expect(screen.getByText("Anexo: lista.pdf")).toBeTruthy();
    expect(deletedFiles()).toEqual([]);
    world.sendError = null;
    await press("Tentar de novo");
    expect(posts()[1][1].body).toEqual({ attachment_file_ids: ["f1"] });
    expect(screen.queryByText("Não enviada")).toBeNull();
    expect(deletedFiles()).toEqual([]);
  });

  test("editar a que falhou devolve anexo e questão ao campo", async () => {
    serve({ uploads: [{ id: "f1", mime: "application/pdf" }], sendError: new ApiError(429, "Aguarde") });
    await show();
    await press(EXTRAS);
    await attachPdf();
    await pickQuestion();
    await press("Enviar");
    await press("Editar");
    expect(screen.queryByText("Não enviada")).toBeNull();
    expect(button("Remover questão")).toBeTruthy();
    await press("Remover anexo lista.pdf");
    expect(deletedFiles()).toEqual(["/files/f1"]);
  });

  test("resposta perdida: a mensagem que chegou na lista não é reenviada nem perde o arquivo", async () => {
    serve({ uploads: [{ id: "f1", mime: "application/pdf" }], sendError: new ApiError(0, "x", true) });
    const { unmount } = await show();
    await press(EXTRAS);
    await attachPdf();
    await press("Enviar");
    world.messages = [
      message(50, { author: ANA, body: null, attachments: [{ file_id: "f1", mime: "application/pdf", position: 0 }] }),
      ...world.messages,
    ];
    await press("Tentar de novo");
    expect(posts()).toHaveLength(1);
    expect(screen.queryByText("Não enviada")).toBeNull();
    await act(async () => unmount());
    expect(deletedFiles()).toEqual([]);
  });

  test("editar com o campo já cheio passa do máximo: avisa e não envia até remover", async () => {
    serve({
      uploads: [1, 2, 3, 4, 5].map((n) => ({ id: `f${n}`, mime: "application/pdf" })),
      sendError: new ApiError(429, "Aguarde"),
    });
    await show();
    await press(EXTRAS);
    await attachPdf();
    await press("Enviar");
    await press(EXTRAS);
    for (let i = 0; i < 4; i++) await attachPdf();
    await press("Editar");
    expect(screen.getByText("Remova anexos: o máximo é 4 por mensagem.")).toBeTruthy();
    expect(isDisabled("Enviar")).toBe(true);
    await fireEvent.press(screen.getAllByRole("button", { name: "Remover anexo lista.pdf" })[0]);
    await tick(1);
    expect(deletedFiles()).toEqual(["/files/f1"]);
    expect(isDisabled("Enviar")).toBe(false);
  });

  test("o envio que falha depois de sair do canal também não deixa arquivo", async () => {
    serve({ uploads: [{ id: "f1", mime: "application/pdf" }] });
    let fail!: () => void;
    const real = apiMock.getMockImplementation()!;
    apiMock.mockImplementation((path: string, init?: { method?: string }) =>
      path === "/channels/c1/messages" && init?.method === "POST"
        ? new Promise((_, reject) => (fail = () => reject(new ApiError(429, "Aguarde"))))
        : real(path, init),
    );
    const { unmount } = await show();
    await press(EXTRAS);
    await attachPdf();
    await press("Enviar");
    await act(async () => unmount());
    expect(deletedFiles()).toEqual([]); // ainda pode dar certo
    await act(async () => fail());
    await tick(1);
    expect(deletedFiles()).toEqual(["/files/f1"]);
  });

  test("resposta perdida: outra mensagem minha só com anexo não passa por esta", async () => {
    serve({ uploads: [{ id: "f1", mime: "application/pdf" }], sendError: new ApiError(0, "x", true) });
    await show();
    await press(EXTRAS);
    await attachPdf();
    await press("Enviar");
    world.messages = [
      message(50, { author: ANA, body: null, attachments: [{ file_id: "f9", mime: "application/pdf", position: 0 }] }),
      ...world.messages,
    ];
    world.sendError = null;
    await press("Tentar de novo");
    expect(posts()).toHaveLength(2);
  });

  test("sair do canal apaga o que ficou no campo e na mensagem que falhou", async () => {
    serve({
      uploads: [
        { id: "f1", mime: "application/pdf" },
        { id: "f2", mime: "application/pdf" },
      ],
      sendError: new ApiError(429, "Aguarde"),
    });
    const { unmount } = await show();
    await press(EXTRAS);
    await attachPdf();
    await press("Enviar");
    await press(EXTRAS);
    await attachPdf();
    await act(async () => unmount());
    await tick(1);
    expect(deletedFiles().sort()).toEqual(["/files/f1", "/files/f2"]);
  });

  test("quem só lê não anexa nem compartilha questão", async () => {
    serve({ detail: community({ visibility: "public", join_policy: "open", my_role: null, my_status: null }) });
    await show();
    noButton(EXTRAS);
    noButton(/^Anexar/);
    noButton("Compartilhar questão");
  });
});

// --- questão ---------------------------------------------------------------------------------------

describe("questão", () => {
  test("compartilhar envia question_id; a bolha mostra o enunciado e Resolver abre a sessão", async () => {
    serve({ messages: [] });
    await show();
    await press(EXTRAS);
    await pickQuestion();
    expect(calls("GET", "/search?q=quanto&type=questions")).toHaveLength(1);
    await press("Enviar");
    expect(posts()[0][1].body).toEqual({ question_id: "q1" });
    expect(screen.getByText(QUESTION.statement)).toBeTruthy();
    await press(`Resolver: ${QUESTION.statement}`);
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: "/sessao",
      params: { queue: JSON.stringify([{ questionId: "q1", topicName: "Matemática", kind: "new" }]) },
    });
  });

  test("o cartão nunca mostra gabarito nem explicação, mesmo que venham", async () => {
    const leaky = { ...QUESTION, correct_index: 1, choices: ["três", "quatro"], explanation: "porque quatro" };
    serve({ messages: [message(1, { body: null, question: leaky })] });
    await show();
    expect(screen.getByText(QUESTION.statement)).toBeTruthy();
    expect(screen.queryByText(/quatro|três|gabarito/i)).toBeNull();
  });

  test("questão que o catálogo não tem: motivo claro e nada se perde", async () => {
    serve({ sendError: new ApiError(404, "Questao nao encontrada") });
    await show();
    await press(EXTRAS);
    await pickQuestion();
    await press("Enviar");
    expect(
      screen.getByText("Esta questão não está no catálogo. Só questões do catálogo podem ser compartilhadas."),
    ).toBeTruthy();
    await press("Editar");
    expect(button("Remover questão")).toBeTruthy();
  });

  test("tirar a questão escolhida", async () => {
    serve();
    await show();
    await press(EXTRAS);
    await pickQuestion();
    await press("Remover questão");
    expect(isDisabled("Enviar")).toBe(true);
  });

  test("<script> no enunciado e no nome é texto", async () => {
    serve({
      messages: [message(1, { author: { ...BIA, display_name: SCRIPT }, question: { ...QUESTION, statement: SCRIPT } })],
    });
    await show();
    expect(screen.getAllByText(SCRIPT)).toHaveLength(2);
  });
});

// --- menções ---------------------------------------------------------------------------------------

describe("menções", () => {
  test("canal público: @ma lista os membros da comunidade com o prefixo e insere @maria", async () => {
    serve({ members: [[member("maria"), member("mario"), member("bia"), member("ana", "member", { id: "u1" })]] });
    await show();
    await type("oi @ma");
    expect(button("Mencionar @maria")).toBeTruthy();
    expect(button("Mencionar @mario")).toBeTruthy();
    noButton("Mencionar @bia");
    await press("Mencionar @maria");
    expect(screen.getByLabelText("Escreva uma mensagem").props.value).toBe("oi @maria ");
    noButton(/^Mencionar/);
    await press("Enviar");
    expect(posts()[0][1].body).toEqual({ body: "oi @maria" });
  });

  test("canal privado: só quem está nele e os administradores", async () => {
    serve({
      detail: community(privateChannel),
      members: [[member("maxi", "admin"), member("mateus", "moderator"), member("marta"), member("maria")]],
      channelMembers: [member("maria")],
    });
    await show();
    await type("@ma");
    expect(button("Mencionar @maria")).toBeTruthy();
    expect(button("Mencionar @maxi")).toBeTruthy();
    noButton("Mencionar @marta"); // membro da comunidade, mas não lê o canal
    noButton("Mencionar @mateus");
  });

  test("procura nas páginas seguintes de membros", async () => {
    serve({ members: [[member("bia")], [member("caio")], [member("maria")]] });
    await show();
    await type("@ma");
    await tick(1);
    await tick(1);
    expect(button("Mencionar @maria")).toBeTruthy();
  });

  test("sem a lista de membros, avisa e o @nome escrito vai assim mesmo", async () => {
    serve({ members: new ApiError(403, "x") });
    await show();
    await type("oi @maria");
    expect(screen.getByText(/Não foi possível carregar os membros/)).toBeTruthy();
    await press("Enviar");
    expect(posts()[0][1].body).toEqual({ body: "oi @maria" });
  });

  test("no meio do texto vale a palavra sob o cursor", async () => {
    serve({ members: [[member("maria")]] });
    await show();
    await type("oi @ma tudo bem");
    noButton(/^Mencionar/);
    await fireEvent(screen.getByLabelText("Escreva uma mensagem"), "selectionChange", {
      nativeEvent: { selection: { start: 6, end: 6 } },
    });
    await tick(1);
    await tick(1);
    await press("Mencionar @maria");
    expect(screen.getByLabelText("Escreva uma mensagem").props.value).toBe("oi @maria tudo bem");
  });

  test("sem @ não pede membros", async () => {
    serve();
    await show();
    await type("ana@x.com");
    expect(calls("GET", "/communities/k1/members")).toHaveLength(0);
  });

  test("o trecho sob o cursor", () => {
    expect(mentionAt("@", 1)).toEqual({ start: 0, prefix: "" });
    expect(mentionAt("oi @Ma tudo", 6)).toEqual({ start: 3, prefix: "ma" });
    expect(mentionAt("oi @ma ", 7)).toBeNull();
    expect(mentionAt("ana@x", 5)).toBeNull();
    expect(mentionAt("@@x", 3)).toBeNull();
    expect(insertMention("oi @ma tudo", 6, "maria")).toEqual({ text: "oi @maria tudo", cursor: 10 });
    expect(insertMention("@mxy", 2, "maria")).toEqual({ text: "@maria ", cursor: 7 });
  });
});

// --- menu ------------------------------------------------------------------------------------------

describe("menu da mensagem", () => {
  test("mensagem alheia para member: sem Apagar", async () => {
    serve({ messages: [message(1)] });
    await show();
    await openMenu();
    const sheet = within(screen.getByTestId("sheet"));
    for (const name of ["Responder", "Reagir", "Salvar na matéria", "Denunciar", "Bloquear @bia"]) {
      expect(sheet.getByRole("button", { name })).toBeTruthy();
    }
    noButton("Apagar");
  });

  test("a própria: Apagar, sem Denunciar nem Bloquear", async () => {
    serve({ messages: [message(1, { author: ANA })] });
    await show();
    await openMenu();
    expect(button("Apagar")).toBeTruthy();
    noButton("Denunciar");
    noButton(/^Bloquear/);
  });

  test.each(["moderator", "admin"] as const)("%s apaga a de outra pessoa", async (role) => {
    serve({ detail: community({ my_role: role }), messages: [message(1)] });
    await show();
    await openMenu();
    expect(button("Apagar")).toBeTruthy();
  });

  test("quem só lê salva e denuncia, mas não responde nem reage", async () => {
    serve({
      detail: community({ visibility: "public", join_policy: "open", my_role: null, my_status: null }),
      messages: [message(1)],
    });
    await show();
    await openMenu();
    expect(button("Salvar na matéria")).toBeTruthy();
    expect(button("Denunciar")).toBeTruthy();
    noButton("Responder");
    noButton("Reagir");
  });

  test("Responder abre a resposta", async () => {
    serve({ messages: [message(1)] });
    await show();
    await openMenu();
    await press("Responder");
    expect(screen.getByText("Respondendo a Bia Lima")).toBeTruthy();
    expect(screen.queryByText("Opções da mensagem")).toBeNull();
  });

  test("Reagir mostra as reações", async () => {
    serve({ messages: [message(1)] });
    await show();
    await openMenu();
    await press("Reagir");
    await fireEvent.press(within(screen.getByTestId("sheet")).getByRole("button", { name: "Curtir" }));
    await tick(1);
    expect(calls("PUT", "/messages/m1/reactions/like")).toHaveLength(1);
  });

  test("apagar pede confirmação e tira a mensagem; a citação dela fica indisponível", async () => {
    const reply = message(2, { reply_to: { id: "m1", author_username: "ana", excerpt: "trecho citado" } });
    serve({ messages: [reply, message(1, { author: ANA })] });
    await show();
    await openMenu();
    await press("Apagar");
    expect(calls("DELETE", "/messages/m1")).toHaveLength(0);
    await press("Confirmar exclusão da mensagem");
    expect(calls("DELETE", "/messages/m1")).toHaveLength(1);
    expect(screen.queryByText("msg 1")).toBeNull();
    expect(screen.queryByText("trecho citado")).toBeNull();
    expect(screen.getByText("mensagem original indisponível")).toBeTruthy();
  });

  test("falha ao apagar mostra o motivo e mantém a mensagem", async () => {
    serve({ messages: [message(1, { author: ANA })], deleteError: new ApiError(500, "Erro 500") });
    await show();
    await openMenu();
    await press("Apagar");
    await press("Confirmar exclusão da mensagem");
    expect(screen.getByText("Não foi possível concluir. Tente de novo.")).toBeTruthy();
    expect(screen.getByText("msg 1")).toBeTruthy();
  });

  test("o autor ainda apaga a que está em análise", async () => {
    serve({ messages: [message(1, { author: ANA, status: "em_analise" })] });
    await show();
    await openMenu();
    await press("Apagar");
    await press("Confirmar exclusão da mensagem");
    expect(calls("DELETE", "/messages/m1")).toHaveLength(1);
  });

  test("denunciar usa o formulário com target_type message", async () => {
    serve({ messages: [message(1)] });
    await show();
    await openMenu();
    await press("Denunciar");
    expect(screen.getByText("Denunciar mensagem")).toBeTruthy();
    await press("Spam");
    await press("Enviar denúncia");
    expect(calls("POST", "/reports")[0][1].body).toEqual({ target_type: "message", target_id: "m1", reason: "spam" });
    expect(screen.getByText("Denúncia enviada")).toBeTruthy();
  });

  test("bloquear o autor some com as mensagens dele e só com elas", async () => {
    serve({ messages: [message(3), message(2, { author: CAIO }), message(1)] });
    await show();
    await openMenu();
    await press("Bloquear @bia");
    expect(calls("PUT", "/blocks/u2")).toHaveLength(0);
    await press("Confirmar bloqueio");
    expect(calls("PUT", "/blocks/u2")).toHaveLength(1);
    expect(screen.queryByText("msg 1")).toBeNull();
    expect(screen.queryByText("msg 3")).toBeNull();
    expect(screen.getByText("msg 2")).toBeTruthy();
    expect(calls("GET", "/channels/c1/messages").length).toBeGreaterThan(1); // relida
    expect(screen.queryByText("Bloquear @bia?")).toBeNull();
  });

  test("bloqueio feito e releitura que falha: as mensagens dele somem assim mesmo", async () => {
    serve({ messages: [message(2, { author: CAIO }), message(1)] });
    await show();
    await openMenu();
    await press("Bloquear @bia");
    const real = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path === "/channels/c1/messages") throw new ApiError(0, "x", true);
      return real(path, init);
    });
    await press("Confirmar bloqueio");
    expect(screen.queryByText("msg 1")).toBeNull();
    expect(screen.getByText("msg 2")).toBeTruthy();
  });

  test("salvar na matéria usa a rota da mensagem e confirma", async () => {
    serve({ messages: [message(1)] });
    await show();
    await openMenu();
    await press("Salvar na matéria");
    await press("Salvar em Matemática");
    expect(calls("POST", "/messages/m1/save-to-subject")[0][1].body).toEqual({ subject_id: "s-mat" });
    expect(screen.getByText("Salvo em Matemática")).toBeTruthy();
  });

  test("salvar de novo na mesma matéria: Já salvo nesta matéria", async () => {
    serve({ messages: [message(1)], saveError: new ApiError(409, "Esta mensagem ja esta nesta materia") });
    await show();
    await openMenu();
    await press("Salvar na matéria");
    await press("Salvar em Matemática");
    expect(screen.getByText("Já salvo nesta matéria")).toBeTruthy();
    expect(screen.queryByText(/^Salvo em/)).toBeNull();
  });

  test("tema escuro: cartão da questão e menu", async () => {
    serve({ messages: [message(1, { question: QUESTION })] });
    await show({ scheme: "dark" });
    await openMenu();
    expect(screen.getByText(QUESTION.statement)).toBeTruthy();
    expect(button("Denunciar")).toBeTruthy();
  });
});

test("SaveToSubjectSheet de publicação continua na rota do post", async () => {
  serve();
  await renderScreen(<SaveToSubjectSheet source={{ type: "post", id: "p1" }} visible onClose={jest.fn()} />);
  await tick(1);
  expect(screen.getByText(/Copia esta publicação/)).toBeTruthy();
  await press("Salvar em Matemática");
  expect(calls("POST", "/posts/p1/save-to-subject")[0][1].body).toEqual({ subject_id: "s-mat" });
  expect(screen.getByText("Salvo em Matemática")).toBeTruthy();
});
