import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { ApiError, api } from "@/api/client";
import type { ConversationOut, SentTutorMessage, TutorMessageIn, TutorMessageOut } from "@/api/types";
import TutorChatScreen from "@/app/(tabs)/ia/tutor/[id]";
import TutorListScreen from "@/app/(tabs)/ia/tutor/index";
import { takeDraft } from "@/features/ia/tutorDrafts";
import { IN_PROGRESS_CHECKS, VERIFY_EVERY_MS } from "@/features/ia/useTutorChat";
import { tokens } from "@/ui/tokens";

import { conversation, consent, me as makeMe, tutorMessage, usage } from "./helpers/ai";
import { renderScreen } from "./helpers/render";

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
    useLocalSearchParams: () => ({ id: "c1" }),
    useFocusEffect: (effect: () => void | (() => void)) => React.useEffect(effect, [effect]),
  };
});
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;

const SCRIPT = "<script>alert(1)</script>";
const LOST = new ApiError(0, "Sem conexão com o servidor", true);

// --- servidor de mentira -----------------------------------------------------------------------

let conversations: ConversationOut[];
let stored: TutorMessageOut[]; // mensagens da conversa c1 no "servidor"
let timezone: string;
let onSend: (body: TutorMessageIn) => Promise<SentTutorMessage>;
let sends: TutorMessageIn[];
let seq: number;

/** Grava a pergunta e a resposta como o servidor faz e devolve o corpo do 201. */
function saveAndAnswer(body: TutorMessageIn, over: Partial<SentTutorMessage> = {}): SentTutorMessage {
  seq += 1;
  const user_message = tutorMessage({
    id: `u${seq}`,
    role: "user",
    content: body.text ?? "",
    mode: body.mode ?? "free",
    hint_level: body.hint_level ?? null,
    client_id: body.client_id ?? null,
  });
  const assistant_message = tutorMessage({
    id: `a${seq}`,
    role: "assistant",
    content: `Resposta ${seq}`,
    mode: body.mode ?? "free",
    ai_generated: true,
    model: "claude-sonnet-5-6",
  });
  stored.push(user_message, assistant_message);
  return {
    user_message,
    assistant_message,
    sources_used: [],
    usage: { model: "claude-sonnet-5-6", input_tokens: 10, output_tokens: 20 },
    truncated: false,
    pdf_truncated: false,
    ...over,
  };
}

const detail = () => ({ ...conversation({ message_count: stored.length }), messages: [...stored] });

beforeEach(() => {
  apiMock.mockReset();
  Object.values(mockRouter).forEach((fn) => fn.mockClear());
  mockRouter.canGoBack.mockReturnValue(true);
  conversations = [];
  stored = [];
  sends = [];
  seq = 0;
  timezone = "America/Sao_Paulo";
  onSend = async (body) => saveAndAnswer(body);
  apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? "GET";
    if (path === "/me") return makeMe({ timezone });
    if (path === "/ai/usage") return usage();
    if (path === "/ai/consent") return consent();
    if (path.startsWith("/ai/conversations") && method === "GET" && path.split("?")[0] === "/ai/conversations") {
      const cursor = new URLSearchParams(path.split("?")[1] ?? "").get("cursor");
      return cursor === "p2"
        ? { items: [conversation({ id: "c9", title: "Mais antiga" })], next_cursor: null }
        : { items: conversations, next_cursor: conversations.length > 1 ? "p2" : null };
    }
    if (path === "/ai/conversations" && method === "POST") return conversation({ id: "c9", title: "Nova conversa" });
    if (path === "/ai/conversations/c1" && method === "GET") return detail();
    if (path === "/ai/conversations/c1/messages" && method === "POST") {
      sends.push(init!.body as TutorMessageIn);
      return onSend(init!.body as TutorMessageIn);
    }
    throw new Error(`rota inesperada ${method} ${path}`);
  });
});

const field = () => screen.getByLabelText("Escreva sua pergunta");
const sendButton = () => screen.getByRole("button", { name: "Enviar" });
const isDisabled = (el: { props: { accessibilityState?: { disabled?: boolean } } }) =>
  el.props.accessibilityState?.disabled === true;
const type = (text: string) => fireEvent.changeText(field(), text);
const chip = (name: string) => screen.getByRole("button", { name });
const posts = () => apiMock.mock.calls.filter(([p, i]) => p === "/ai/conversations/c1/messages" && i?.method === "POST");

async function openChat(opts?: { messages?: TutorMessageOut[] }) {
  stored = opts?.messages ? [...opts.messages] : [];
  const view = await renderScreen(<TutorChatScreen />);
  await screen.findByLabelText("Escreva sua pergunta");
  return view;
}

// --- lista -------------------------------------------------------------------------------------

describe("lista de conversas", () => {
  test("mostra as conversas, abre uma e tem o botao Nova conversa", async () => {
    conversations = [
      conversation({ id: "c1", title: "Probabilidade condicional", message_count: 4 }),
      conversation({ id: "c2", title: "Derivadas", message_count: 2 }),
    ];
    await renderScreen(<TutorListScreen />);
    expect(await screen.findByText("Probabilidade condicional")).toBeTruthy();
    expect(screen.getByText("Derivadas")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Nova conversa" })).toBeTruthy();
    // Abrir uma conversa leva à tela dela.
    await fireEvent.press(screen.getByRole("button", { name: /Derivadas/ }));
    expect(mockRouter.push).toHaveBeenCalledWith("/ia/tutor/c2");
  });

  test("sem conversas mostra o estado vazio e o botao Nova conversa", async () => {
    conversations = [];
    await renderScreen(<TutorListScreen />);
    expect(await screen.findByText("Nenhuma conversa ainda")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Nova conversa" })).toBeTruthy();
  });

  test("Nova conversa cria na API e abre a conversa", async () => {
    await renderScreen(<TutorListScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Nova conversa" }));
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/ia/tutor/c9"));
    const create = apiMock.mock.calls.find(([p, i]) => p === "/ai/conversations" && i?.method === "POST");
    expect(create?.[1].body).toEqual({});
  });

  test("no limite de conversas diz o que fazer e nao abre nada", async () => {
    apiMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path === "/me") return makeMe();
      if (path === "/ai/conversations" && init?.method === "POST") throw new ApiError(409, "texto do servidor");
      if (path.startsWith("/ai/conversations")) return { items: [], next_cursor: null };
      throw new Error(`rota inesperada ${path}`);
    });
    await renderScreen(<TutorListScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Nova conversa" }));
    expect(await screen.findByText(/limite de conversas/)).toBeTruthy();
    expect(screen.queryByText("texto do servidor")).toBeNull();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  test("carrega a proxima pagina", async () => {
    conversations = [conversation({ id: "c1", title: "A" }), conversation({ id: "c2", title: "B" })];
    await renderScreen(<TutorListScreen />);
    await fireEvent.press(await screen.findByRole("button", { name: "Carregar mais conversas" }));
    expect(await screen.findByText("Mais antiga")).toBeTruthy();
  });

  test("sem consentimento a lista leva ao cartao de consentimento do hub", async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/me") return makeMe();
      throw new ApiError(403, "x", false, { code: "consent_required" });
    });
    await renderScreen(<TutorListScreen />);
    await waitFor(() => expect(mockRouter.dismissTo).toHaveBeenCalledWith("/ia"));
  });
});

// --- conversa ----------------------------------------------------------------------------------

describe("conversa", () => {
  test("mensagens do aluno e da IA saem como texto puro, as da IA com o selo Gerado por IA", async () => {
    await openChat({
      messages: [
        tutorMessage({ id: "u1", role: "user", content: `${SCRIPT} e **negrito**` }),
        tutorMessage({
          id: "a1",
          role: "assistant",
          content: "**Resposta** com [link](http://x.com) e <b>html</b>",
          ai_generated: true,
        }),
      ],
    });
    expect(screen.getByText(`${SCRIPT} e **negrito**`)).toBeTruthy();
    expect(screen.getByText("**Resposta** com [link](http://x.com) e <b>html</b>")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    // Selo so na mensagem da IA (o aviso fixo nao e selo).
    expect(screen.getAllByLabelText("Gerado por IA")).toHaveLength(1);
  });

  test("o aviso diz que a IA pode errar e pede para comparar com o gabarito oficial", async () => {
    await openChat();
    expect(screen.getByText(/pode errar/)).toBeTruthy();
    expect(screen.getByText(/gabarito oficial/)).toBeTruthy();
  });

  test("os chips mandam o modo certo e a dica sobe de 1 a 3 e para no 3", async () => {
    await openChat();
    // Conversa vazia e campo vazio: nao ha o que explicar, os chips ficam desligados.
    expect(isDisabled(chip("Dica"))).toBe(true);

    await type("Me ajuda com a questao 3");
    await fireEvent.press(chip("Dica"));
    await waitFor(() => expect(sends).toHaveLength(1));
    expect(sends[0]).toEqual({ text: "Me ajuda com a questao 3", mode: "hint", hint_level: 1, client_id: expect.any(String) });

    for (const [i, level] of [2, 3, 3].entries()) {
      await waitFor(() => expect(isDisabled(chip("Dica"))).toBe(false));
      await fireEvent.press(chip("Dica"));
      await waitFor(() => expect(sends).toHaveLength(i + 2));
      expect(sends[sends.length - 1]).toMatchObject({ mode: "hint", hint_level: level });
    }
    expect(sends.map((s) => s.hint_level)).toEqual([1, 2, 3, 3]);

    // Outro modo nao leva hint_level, e a escada de dicas recomeca no 1.
    await waitFor(() => expect(isDisabled(chip("Explicar"))).toBe(false));
    await fireEvent.press(chip("Explicar"));
    await waitFor(() => expect(sends).toHaveLength(5));
    expect(sends[4].mode).toBe("explain");
    expect("hint_level" in sends[4]).toBe(false);
    await waitFor(() => expect(isDisabled(chip("Dica"))).toBe(false));
    await fireEvent.press(chip("Dica"));
    await waitFor(() => expect(sends).toHaveLength(6));
    expect(sends[5]).toMatchObject({ mode: "hint", hint_level: 1 });

    await fireEvent.press(chip("Passo a passo"));
    await waitFor(() => expect(sends).toHaveLength(7));
    expect(sends[6].mode).toBe("steps");
    await waitFor(() => expect(isDisabled(chip("Questão parecida"))).toBe(false));
    await fireEvent.press(chip("Questão parecida"));
    await waitFor(() => expect(sends).toHaveLength(8));
    expect(sends[7].mode).toBe("similar");
    await waitFor(() => expect(isDisabled(chip("Explicar o assunto"))).toBe(false));
    await fireEvent.press(chip("Explicar o assunto"));
    await waitFor(() => expect(sends).toHaveLength(9));
    expect(sends[8].mode).toBe("topic");
  });

  test("mensagem comum vai no modo livre e usa o texto digitado", async () => {
    await openChat();
    await type("  O que é um evento independente?  ");
    await fireEvent.press(sendButton());
    await waitFor(() => expect(sends).toHaveLength(1));
    expect(sends[0]).toEqual({ text: "O que é um evento independente?", mode: "free", client_id: expect.any(String) });
    expect(await screen.findByText("Resposta 1")).toBeTruthy();
    expect(field().props.value).toBe("");
  });

  test("Enviar fica desligado sem texto e enquanto envia, e a espera e anunciada", async () => {
    let finish!: () => void;
    onSend = (body) => new Promise<SentTutorMessage>((resolve) => (finish = () => resolve(saveAndAnswer(body))));
    await openChat();
    expect(isDisabled(sendButton())).toBe(true);
    await type("   ");
    expect(isDisabled(sendButton())).toBe(true);
    await type("Oi");
    expect(isDisabled(sendButton())).toBe(false);

    await fireEvent.press(sendButton());
    // A pergunta aparece na hora, o indicador e uma regiao viva e nada mais pode ser enviado.
    expect(await screen.findByText("Oi")).toBeTruthy();
    const thinking = screen.getByLabelText("Pensando…");
    expect(thinking.props.accessibilityLiveRegion).toBe("polite");
    await type("Outra");
    expect(isDisabled(sendButton())).toBe(true);
    expect(isDisabled(chip("Dica"))).toBe(true);
    await fireEvent.press(sendButton());
    expect(posts()).toHaveLength(1);

    await act(async () => finish());
    expect(await screen.findByText("Resposta 1")).toBeTruthy();
    expect(screen.queryByLabelText("Pensando…")).toBeNull();
    expect(isDisabled(sendButton())).toBe(false);
  });

  test("a mensagem aparece na hora, falha com Tentar de novo e a nova tentativa nao duplica", async () => {
    let attempt = 0;
    onSend = async (body) => {
      attempt += 1;
      if (attempt === 1) throw new ApiError(502, "texto cru do provedor");
      return saveAndAnswer(body);
    };
    await openChat();
    await type("Quanto é 2+2?");
    await fireEvent.press(sendButton());

    // Falhou: a bolha continua, marcada em texto (nao so por cor), e o erro nao vaza o texto do servidor.
    expect(await screen.findByText("Não enviada")).toBeTruthy();
    expect(screen.getAllByText("Quanto é 2+2?")).toHaveLength(1);
    expect(screen.queryByText("texto cru do provedor")).toBeNull();
    expect(screen.getByText(/provedor de IA não conseguiu responder/)).toBeTruthy();

    await fireEvent.press(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Resposta 1")).toBeTruthy();
    // Uma bolha so, e so uma mensagem gravada: a nova tentativa reaproveitou a mesma entrada.
    expect(screen.getAllByText("Quanto é 2+2?")).toHaveLength(1);
    expect(screen.queryByText("Não enviada")).toBeNull();
    expect(stored.filter((m) => m.role === "user")).toHaveLength(1);
    expect(posts()).toHaveLength(2);
    expect(posts()[0][1].body).toEqual(posts()[1][1].body);
  });

  test("resposta perdida na rede: confere sozinho, acha a mensagem gravada e nao manda de novo", async () => {
    onSend = async (body) => {
      saveAndAnswer(body); // o servidor gravou e respondeu, mas a resposta nao chegou
      throw LOST;
    };
    await openChat();
    await type("Explique P(A|B)");
    await fireEvent.press(sendButton());
    expect(await screen.findByText("Resposta 1")).toBeTruthy();
    expect(posts()).toHaveLength(1);
    expect(screen.getAllByText("Explique P(A|B)")).toHaveLength(1);
    expect(screen.queryByText("Não enviada")).toBeNull();
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
  });

  test("Editar devolve a mensagem que falhou ao campo", async () => {
    onSend = async () => {
      throw new ApiError(502, "x");
    };
    await openChat();
    await type("Minha pergunta");
    await fireEvent.press(sendButton());
    await fireEvent.press(await screen.findByRole("button", { name: "Editar mensagem" }));
    expect(field().props.value).toBe("Minha pergunta");
    expect(screen.queryByText("Não enviada")).toBeNull();
    expect(isDisabled(sendButton())).toBe(false);
  });

  test("cota estourada diz o que acabou, o limite e a renovacao no fuso do perfil, e guarda o texto", async () => {
    timezone = "Asia/Tokyo";
    onSend = async () => {
      throw new ApiError(
        429,
        "x",
        false,
        { code: "quota_exceeded", which: "daily_chat", limit: 40, used: 40, resets_at: "2026-12-27T03:00:00Z" },
        3600,
      );
    };
    await openChat();
    await screen.findByLabelText("Escreva sua pergunta");
    await waitFor(() => expect(apiMock.mock.calls.some(([p]) => p === "/me")).toBe(true));
    await act(async () => {}); // o perfil chegou
    await type("Quero outra dica");
    await fireEvent.press(sendButton());

    expect(await screen.findByText(/Você usou 40 de 40 mensagens do Tutor de hoje/)).toBeTruthy();
    // O aviso tem a mesma margem do resto da conversa (antes encostava nas bordas da tela).
    const box = StyleSheet.flatten(screen.getByTestId("tutor-notice").props.style);
    expect(box.paddingHorizontal).toBe(tokens.space.md);
    expect(screen.getByText(/27\/12\/2026 às 12:00/)).toBeTruthy(); // 03:00 UTC = 12:00 em Toquio
    // O texto digitado volta ao campo (nao se perde) e nao fica uma bolha falha esperando retry inutil.
    expect(field().props.value).toBe("Quero outra dica");
    expect(screen.queryByText("Não enviada")).toBeNull();
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
  });

  test("IA fora do ar (503) diz isso com clareza e que o resto do app segue", async () => {
    onSend = async () => {
      throw new ApiError(503, "x");
    };
    await openChat();
    await type("Oi");
    await fireEvent.press(sendButton());
    expect(await screen.findByText(/A IA não está disponível agora/)).toBeTruthy();
    expect(screen.getByText(/recursos gratuitos do app continuam funcionando/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
  });

  test("sem consentimento leva ao cartao de consentimento do hub e nao perde o rascunho", async () => {
    onSend = async () => {
      throw new ApiError(403, "x", false, { code: "consent_required" });
    };
    const { client } = await openChat();
    await type("Minha dúvida longa");
    await fireEvent.press(sendButton());
    await waitFor(() => expect(mockRouter.dismissTo).toHaveBeenCalledWith("/ia"));
    // O aceite deixou de valer: o cache do consentimento nao e mais confiavel e e relido. A tela do Tutor
    // observa o consentimento (para o historico), entao a invalidacao vira uma nova leitura na hora.
    const consentState = client.getQueryState(["ai", "consent"]);
    const reads = apiMock.mock.calls.filter(([p]) => p === "/ai/consent").length;
    expect(consentState?.isInvalidated || reads >= 2).toBe(true);
    expect(takeDraft("c1")).toBe("Minha dúvida longa");
    expect(takeDraft("c1")).toBeNull(); // so vale uma vez
  });

  test("a linha de fontes usadas aparece so quando a resposta devolve fontes", async () => {
    onSend = async (body) => saveAndAnswer(body, { sources_used: ["matéria", "3 erros recentes"] });
    await openChat();
    expect(screen.queryByText(/^Usei:/)).toBeNull();
    await type("Me explica");
    await fireEvent.press(sendButton());
    expect(await screen.findByText("Usei: matéria, 3 erros recentes")).toBeTruthy();

    // A proxima resposta, sem fontes, nao deixa a linha antiga pendurada.
    onSend = async (body) => saveAndAnswer(body, { sources_used: [] });
    await type("E agora?");
    await fireEvent.press(sendButton());
    await screen.findByText("Resposta 2");
    expect(screen.queryByText(/^Usei:/)).toBeNull();
  });

  test("avisa quando a resposta foi cortada no limite de tamanho", async () => {
    onSend = async (body) => saveAndAnswer(body, { truncated: true });
    await openChat();
    await type("Resuma tudo");
    await fireEvent.press(sendButton());
    expect(await screen.findByText(/resposta foi cortada/)).toBeTruthy();
  });

  test("conversa que nao existe mais mostra o estado e um caminho de volta", async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/me") return makeMe();
      throw new ApiError(404, "nao encontrada");
    });
    await renderScreen(<TutorChatScreen />);
    expect(await screen.findByText("Conversa não encontrada")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Voltar" }));
    expect(mockRouter.back).toHaveBeenCalled();
  });

  test("conversa cheia (409) manda comecar outra", async () => {
    onSend = async () => {
      throw new ApiError(409, "texto do servidor");
    };
    await openChat();
    await type("Oi");
    await fireEvent.press(sendButton());
    expect(await screen.findByText(/chegou ao limite de mensagens/)).toBeTruthy();
    expect(screen.queryByText("texto do servidor")).toBeNull();
  });
});

// --- falha incerta e envio em andamento --------------------------------------------------------

const VERIFYING = "Verificando se a mensagem chegou…";
const IN_PROGRESS = new ApiError(409, "Erro 409", false, { code: "in_progress" });
const advance = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
const retryButton = () => screen.queryByRole("button", { name: "Tentar de novo" });

describe("falha incerta: repetir com o mesmo client_id nao duplica", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test("sem resposta e sem a mensagem no servidor: oferece Tentar de novo na hora, com o mesmo client_id", async () => {
    for (const lost of [LOST, new ApiError(502, "Erro 502"), new ApiError(503, "Erro 503"), new ApiError(504, "x")]) {
      sends = [];
      onSend = async (body) => {
        if (sends.length === 1) throw lost;
        return saveAndAnswer(body);
      };
      const view = await openChat();
      await type("Explique P(A|B)");
      await fireEvent.press(sendButton());
      expect(await screen.findByText("Não enviada")).toBeTruthy(); // sem esperar janela nenhuma
      expect(sends).toHaveLength(1);

      await fireEvent.press(retryButton()!);
      expect(await screen.findByText(/^Resposta \d$/)).toBeTruthy();
      expect(sends).toHaveLength(2);
      expect(sends[0].client_id).toEqual(expect.any(String));
      expect(sends[1]).toEqual(sends[0]);
      expect(screen.getAllByText("Explique P(A|B)")).toHaveLength(1);
      await view.unmount();
    }
  });

  test("in_progress: rele a conversa ate a resposta aparecer, sem botoes e sem reenviar", async () => {
    onSend = async (body) => {
      if (sends.length === 1) {
        setTimeout(() => saveAndAnswer(body), 20_000); // o servidor ainda esta no modelo
        throw LOST;
      }
      throw IN_PROGRESS;
    };
    await openChat();
    await type("Quanto é 2+2?");
    await fireEvent.press(sendButton());
    expect(await screen.findByText("Não enviada")).toBeTruthy();
    await fireEvent.press(retryButton()!);

    // O aviso e uma regiao viva, e nada se reenvia enquanto a resposta ainda pode chegar.
    expect(await screen.findByText(VERIFYING)).toBeTruthy();
    expect(screen.getByLabelText(VERIFYING).props.accessibilityLiveRegion).toBe("polite");
    expect(retryButton()).toBeNull();
    expect(screen.queryByRole("button", { name: "Editar mensagem" })).toBeNull();
    expect(isDisabled(sendButton())).toBe(true);

    await advance(25_000);
    expect(await screen.findByText("Resposta 1")).toBeTruthy();
    expect(screen.queryByText(VERIFYING)).toBeNull();
    expect(screen.getAllByText("Quanto é 2+2?")).toHaveLength(1);
    expect(sends).toHaveLength(2);
  });

  test("in_progress que nunca termina: para de reler e devolve o Tentar de novo com aviso claro", async () => {
    onSend = async () => {
      throw IN_PROGRESS;
    };
    await openChat();
    await type("Me explica");
    await fireEvent.press(sendButton());
    expect(await screen.findByText(VERIFYING)).toBeTruthy();
    await advance(IN_PROGRESS_CHECKS * VERIFY_EVERY_MS + 1_000);
    expect(await screen.findByText(/A IA ainda está respondendo esta mensagem/)).toBeTruthy();
    expect(screen.queryByText(/chegou ao limite de mensagens/)).toBeNull(); // nao e "conversa cheia"
    expect(retryButton()).toBeTruthy();
    expect(sends).toHaveLength(1);
  });

  test("Editar depois de falha incerta: sem mudar nada repete o client_id; com o texto mudado, nao", async () => {
    onSend = async (body) => {
      if (sends.length % 2 === 1) throw LOST;
      return saveAndAnswer(body);
    };
    await openChat();
    await type("Explique P(A|B)");
    await fireEvent.press(sendButton());
    await fireEvent.press(await screen.findByRole("button", { name: "Editar mensagem" }));
    await fireEvent.press(sendButton()); // o mesmo conteudo: nao pode ser cobrado de novo
    expect(await screen.findByText("Resposta 1")).toBeTruthy();
    expect(sends[1]).toEqual(sends[0]);

    await type("E P(B|A)?");
    await fireEvent.press(sendButton());
    await fireEvent.press(await screen.findByRole("button", { name: "Editar mensagem" }));
    await type("E P(B|A), por quê?");
    await fireEvent.press(sendButton());
    expect(await screen.findByText("Resposta 2")).toBeTruthy();
    expect(new Set(sends.map((b) => b.client_id)).size).toBe(3);
  });

  test("client_id_reused tem texto proprio, nao 'conversa cheia'", async () => {
    onSend = async () => {
      throw new ApiError(409, "Erro 409", false, { code: "client_id_reused" });
    };
    await openChat();
    await type("Oi");
    await fireEvent.press(sendButton());
    expect(await screen.findByText(/Use Editar mensagem e envie de novo/)).toBeTruthy();
    expect(screen.queryByText(/chegou ao limite de mensagens/)).toBeNull();
  });

  test("mensagem igual de outro envio nao conta como entregue", async () => {
    onSend = async (body) => {
      saveAndAnswer({ ...body, client_id: "de-outro-aparelho" });
      throw LOST;
    };
    await openChat();
    await type("igual");
    await fireEvent.press(sendButton());
    expect(await screen.findByText("Não enviada")).toBeTruthy();
  });

  test("dois toques seguidos em Tentar de novo mandam uma vez so", async () => {
    let attempt = 0;
    let finish!: () => void;
    onSend = (body) => {
      attempt += 1;
      if (attempt === 1) return Promise.reject(new ApiError(502, "texto do provedor"));
      return new Promise<SentTutorMessage>((resolve) => (finish = () => resolve(saveAndAnswer(body))));
    };
    await openChat();
    await type("Oi");
    await fireEvent.press(sendButton());
    const button = await screen.findByRole("button", { name: "Tentar de novo" });
    await act(async () => {
      void fireEvent.press(button);
      void fireEvent.press(button);
    });
    expect(posts()).toHaveLength(2); // o original e UM reenvio
    await act(async () => finish());
    expect(await screen.findByText("Resposta 1")).toBeTruthy();
    expect(posts()).toHaveLength(2);
    expect(stored.filter((m) => m.role === "user")).toHaveLength(1);
  });
});
