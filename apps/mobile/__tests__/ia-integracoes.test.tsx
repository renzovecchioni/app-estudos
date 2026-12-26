import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, waitFor } from "@testing-library/react-native";
import { Slot, Stack, router } from "expo-router";
import { renderRouter, screen } from "expo-router/testing-library";

import { ApiError, api } from "@/api/client";
import { useSession } from "@/api/session";
import type { AuthorOut, MessageOut, PostOut, QuestionView } from "@/api/types";
import * as TabsLayout from "@/app/(tabs)/_layout";
import SubjectDashboardScreen from "@/app/(tabs)/aprender/[subjectId]/index";
import * as AprenderLayout from "@/app/(tabs)/aprender/_layout";
import * as ComunidadesLayout from "@/app/(tabs)/comunidades/_layout";
import * as RedeLayout from "@/app/(tabs)/rede/_layout";
import * as VoceLayout from "@/app/(tabs)/voce/_layout";
import * as IaLayout from "@/app/(tabs)/ia/_layout";
import GenerationScreen from "@/app/(tabs)/ia/criar/[id]";
import CreateScreen from "@/app/(tabs)/ia/criar/index";
import IaScreen from "@/app/(tabs)/ia/index";
import TutorChatScreen from "@/app/(tabs)/ia/tutor/[id]";
import TutorListScreen from "@/app/(tabs)/ia/tutor/index";
import SessaoScreen from "@/app/sessao";
import { MaterialsSection } from "@/features/aprender/MaterialsSection";
import { MessageMenu } from "@/features/comunidades/MessageMenu";
import { stashAsk, takeAsk } from "@/features/ia/tutorAsk";
import { PostCard } from "@/features/rede/PostCard";
import { Button } from "@/ui/Button";
import { ThemeProvider } from "@/ui/theme";

import { consent, conversation, generation, me, usage } from "./helpers/ai";
import { renderScreen } from "./helpers/render";

// A árvore REAL do roteador, como em `navegacao-entre-abas`: o que estes testes guardam (a aba IA presa na
// tela aberta por outra aba, Voltar que não chega ao hub, o aceite que perde a questão) só existe no estado
// de navegação de verdade.
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/lib/reminders", () => ({ remindersSupported: false, syncReminder: jest.fn(), cancelReminder: jest.fn(async () => {}) }));
jest.mock("@/api/client", () => ({ ...jest.requireActual("@/api/client"), api: jest.fn() }));

const apiMock = api as jest.Mock;

const SUBJECT = {
  subject_id: "s1", name: "Probabilidade", is_catalog: true, exam_date: null, daily_minutes: 20, topic_count: 1,
  studied_seconds: 0, answered: 0, correct: 0, accuracy: null, progress: null,
};
const AUTHOR: AuthorOut = { id: "u2", username: "bia", display_name: "Bia", avatar_file_id: null };

const material = (over: Record<string, unknown>) => ({
  id: "m1", subject_id: "s1", kind: "note", title: "Nota", body: "texto", url: null, file_id: null,
  origin: "own", source_label: null, created_at: "2026-12-20T10:00:00Z", ...over,
});
const MINDMAP = JSON.stringify({ root: { label: "Probabilidade", children: [{ label: "Eventos independentes", children: [] }] } });
const EXERCISES = JSON.stringify({
  items: [{ statement: "Quanto é P(A|B)?", choices: ["0,2", "0,3", "0,4"], answer_index: 1, explanation: "Divida pela probabilidade de B." }],
});

const message = (over: Partial<MessageOut> = {}): MessageOut => ({
  id: "m1", channel_id: "c1", author: AUTHOR, body: "Olhem esta", created_at: "2026-12-26T10:00:00Z",
  attachments: [], reply_to: null, question: null, mentions: [], mentions_me: false, reactions: {}, my_reactions: [],
  status: "ok", ...over,
});
const post = (over: Partial<PostOut> = {}): PostOut => ({
  id: "p1", author: AUTHOR, kind: "text", title: "Dúvida", body: "Alguém explica?", visibility: "public", audience: "public",
  subject: null, topic: null, attachments: [], question: null, achievement: null, support_count: 0, comment_count: 0,
  answer_count: 0, supported_by_me: false, saved_by_me: false, status: "visible", created_at: "2026-12-26T10:00:00Z",
  ...over,
});
const postQuestion: QuestionView = {
  statement: "Quanto é 2 + 2?", choices: ["3", "4", "5"], my_answer_index: 1, correct_index: 1, explanation: "Soma simples.",
};

let client: QueryClient;
let accepted: boolean;
let materials: unknown[];
let questionFails: boolean;
let flashcards: unknown[];

const convBodies = () =>
  apiMock.mock.calls.filter(([p, i]) => p === "/ai/conversations" && i?.method === "POST").map(([, i]) => i.body);

beforeEach(() => {
  accepted = true;
  materials = [];
  flashcards = [];
  questionFails = false;
  takeAsk(); // o pedido pendente e memoria do modulo
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  apiMock.mockReset().mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? "GET";
    if (path === "/me") return me();
    if (path === "/enrollments") return [{ subject_id: "s1", daily_minutes: 20 }];
    if (path === "/settings") return {};
    if (path === "/ai/usage") return usage();
    if (path === "/ai/consent" && method === "PUT") {
      accepted = true;
      return consent();
    }
    if (path === "/ai/consent") return consent({ accepted, accepted_at: accepted ? "2026-12-20T12:00:00Z" : null });
    if (path === "/learn/subjects") return [SUBJECT];
    if (path.startsWith("/materials")) return materials;
    if (path.startsWith("/flashcards")) return flashcards;
    if (path.startsWith("/questions/") && !path.endsWith("/solution")) {
      if (questionFails) throw new ApiError(404, "Questão não encontrada");
      return { id: "q1", topic_id: "t1", statement: "Qual é P(A|B)?", choices: ["0,3", "0,48"], source: "teste", license: null };
    }
    if (path === "/attempts") {
      return {
        id: "a1", is_correct: false, correct_answer: "0,3", short_solution: "P(A|B) = 0,3.", mistake_id: "x",
        review_stage: 0, next_review_at: "2026-12-27T00:00:00Z",
      };
    }
    if (path.endsWith("/solution")) return { question_id: "q1", correct_answer: "0,3", short_solution: "x", step_solution: null };
    if (path === "/ai/conversations" && method === "POST") {
      if (!accepted) throw new ApiError(403, "x", false, { code: "consent_required" });
      return conversation({ id: "c9", ...(init?.body as object) });
    }
    if (path === "/ai/conversations/c9") return { ...conversation({ id: "c9" }), messages: [] };
    if (path.startsWith("/ai/conversations")) {
      if (!accepted) throw new ApiError(403, "x", false, { code: "consent_required" });
      return { items: [], next_cursor: null };
    }
    if (path === "/ai/generations/g1") {
      return { ...generation({ id: "g1", status: "failed", error_code: "consent_required" }), result: null };
    }
    if (path.startsWith("/ai/generations")) return { items: [], next_cursor: null };
    throw new ApiError(500, `rota inesperada ${method} ${path}`);
  });
});
afterEach(() => client.clear());

let view: Awaited<ReturnType<typeof renderRouter>>;
const open = async (initialUrl: string) => void (view = await renderRouter(routes, { initialUrl }));

const Empty = () => null;
const onClose = jest.fn();
const routes = {
  _layout: () => (
    <QueryClientProvider client={client}>
      <ThemeProvider scheme="light">
        <Slot />
      </ThemeProvider>
    </QueryClientProvider>
  ),
  "(tabs)/_layout": TabsLayout,
  sessao: SessaoScreen,
  "(tabs)/ia/_layout": IaLayout,
  "(tabs)/ia/index": IaScreen,
  "(tabs)/ia/criar/index": CreateScreen,
  "(tabs)/ia/criar/[id]": GenerationScreen,
  "(tabs)/ia/tutor/index": TutorListScreen,
  "(tabs)/ia/tutor/[id]": TutorChatScreen,
  "(tabs)/aprender/_layout": AprenderLayout,
  "(tabs)/aprender/index": Empty,
  "(tabs)/aprender/[subjectId]/index": SubjectDashboardScreen,
  "(tabs)/aprender/materiais": () => <MaterialsSection subjectId="s1" />,
  "(tabs)/comunidades/_layout": ComunidadesLayout,
  "(tabs)/comunidades/index": Empty,
  "(tabs)/comunidades/menu": () => (
    <MessageMenu message={message({ question: { id: "q1", statement: "Qual é P(A|B)?", subject_name: "Probabilidade" } })} isOwn={false} role="member" blockedReason={null} onReply={jest.fn()} onClose={onClose} />
  ),
  "(tabs)/comunidades/menu-sem-questao": () => (
    <MessageMenu message={message()} isOwn={false} role="member" blockedReason={null} onReply={jest.fn()} onClose={onClose} />
  ),
  "(tabs)/rede/_layout": RedeLayout,
  "(tabs)/rede/index": Empty,
  "(tabs)/rede/questao": () => <PostCard post={post({ kind: "question", title: null, body: null, question: postQuestion })} />,
  "(tabs)/rede/texto": () => <PostCard post={post()} />,
  "(tabs)/voce/_layout": VoceLayout,
  "(tabs)/voce/index": Empty,
};

/** As telas empilhadas na aba IA, de baixo para cima. */
function iaStack(): string[] {
  type State = { routes: { name: string; state?: State }[] };
  const find = (state?: State): State | undefined =>
    state?.routes.map((r) => (r.name === "ia" ? r.state : find(r.state))).find(Boolean);
  return find(view.getRouterState() as State)!.routes.map((r) => r.name);
}
const press = (label: string) => fireEvent.press(screen.getByRole("button", { name: label }));
const at = (path: string) => waitFor(() => expect(view.getPathname()).toBe(path));

describe("Aprender: biblioteca com o que a IA criou", () => {
  test("test_materials_section_renders_ai_notes_mindmaps_exercises_and_flashcards_with_badge_and_origin", async () => {
    materials = [
      material({ id: "a1", kind: "note", title: "Resposta salva", body: "Resumo <b>puro</b>", origin: "ai", ai_generated: true, source_label: "Gerado por IA" }),
      material({ id: "a2", kind: "mindmap", title: "Mapa de probabilidade", body: MINDMAP, origin: "ai", ai_generated: true }),
      material({ id: "a3", kind: "exercises", title: "Lista gerada", body: EXERCISES, origin: "ai", ai_generated: true }),
      material({ id: "a4", kind: "note", title: "Resumo da aula", body: "Da gravação", origin: "recording", ai_generated: true, source_label: "Aula de 20/12" }),
      material({ id: "a5", kind: "note", title: "Minha nota", body: "feita a mão" }),
    ];
    flashcards = [
      { id: "f1", subject_id: "s1", front: "O que é P(A|B)?", back: "Condicional", ai_generated: true, created_at: "2026-12-20T10:00:00Z" },
      { id: "f2", subject_id: "s1", front: "Cartão manual", back: "x", created_at: "2026-12-20T10:00:00Z" },
    ];
    await open("/aprender/materiais");
    expect(await screen.findByText("Resposta salva")).toBeTruthy();
    // Tipo em texto, para cada coisa que a IA cria.
    expect(screen.getByText("Mapa mental")).toBeTruthy();
    expect(screen.getByText("Exercícios")).toBeTruthy();
    expect(screen.getAllByText("Flashcard")).toHaveLength(2);
    // Selo nos 5 conteúdos de IA (nota, mapa, exercícios, gravação e flashcard) e em mais nenhum.
    expect(screen.getAllByLabelText("Gerado por IA")).toHaveLength(5);
    // Origem: a gravação diz de qual aula veio; o corpo vem como texto puro.
    expect(screen.getByText("Aula de 20/12")).toBeTruthy();
    expect(screen.getByText("Resumo <b>puro</b>")).toBeTruthy();
    // O JSON nunca vai à tela; o mapa abre pelo toque e reaproveita a árvore da aba IA.
    expect(screen.queryByText(/"root"/)).toBeNull();
    expect(screen.queryByText("Eventos independentes")).toBeNull();
    await fireEvent.press(screen.getByLabelText("Ver conteúdo de Mapa de probabilidade"));
    expect(await screen.findByText("Eventos independentes")).toBeTruthy();
  });

  test("test_exercises_material_hides_answers_until_tapped", async () => {
    materials = [material({ id: "a3", kind: "exercises", title: "Lista gerada", body: EXERCISES, origin: "ai", ai_generated: true })];
    await open("/aprender/materiais");
    await fireEvent.press(await screen.findByLabelText("Ver conteúdo de Lista gerada"));
    expect(screen.getByText("Quanto é P(A|B)?")).toBeTruthy();
    expect(screen.getByText("B) 0,3")).toBeTruthy();
    expect(screen.queryByText(/Resposta:/)).toBeNull();
    expect(screen.queryByText("Divida pela probabilidade de B.")).toBeNull();
    await press("Mostrar resposta");
    expect(screen.getByText("Resposta: B) 0,3")).toBeTruthy();
    expect(screen.getByText("Divida pela probabilidade de B.")).toBeTruthy();
    await press("Esconder resposta");
    expect(screen.queryByText(/Resposta:/)).toBeNull();
  });
});

describe("Aprender: das questões e da matéria para a IA", () => {
  test("test_question_screen_offers_ask_tutor_with_question_id_after_answering_and_subject_preselected", async () => {
    const queue = JSON.stringify([{ questionId: "q1", topicName: "Condicional", kind: "new", subjectId: "s1" }]);
    await open(`/sessao?queue=${encodeURIComponent(queue)}`);
    await screen.findByText("Qual é P(A|B)?");
    // Antes de responder não há o que perguntar ao Tutor (a solução ainda não foi revelada).
    expect(screen.queryByRole("button", { name: "Perguntar ao Tutor" })).toBeNull();
    await fireEvent.press(screen.getByText("0,48"));
    await fireEvent.press(await screen.findByRole("button", { name: "Perguntar ao Tutor" }));
    await at("/ia/tutor");
    expect(screen).toHaveSearchParams({ question_id: "q1", subject_id: "s1" });
    // A lista do Tutor mostra a questão e abre a conversa já ligada a ela, com a matéria escolhida.
    expect(await screen.findByText("Qual é P(A|B)?")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Matéria Probabilidade", selected: true })).toBeTruthy();
    await press("Conversar sobre esta questão");
    await at("/ia/tutor/c9");
    expect(convBodies()).toEqual([{ subject_id: "s1", question_id: "q1" }]);
    // Nada foi enviado ao modelo: só a conversa foi criada.
    expect(apiMock.mock.calls.some(([p]) => String(p).endsWith("/messages"))).toBe(false);
    // O pedido foi usado: ao voltar, a lista não oferece a mesma conversa outra vez.
    await press("Voltar");
    await at("/ia/tutor");
    expect(await screen.findByRole("button", { name: "Nova conversa" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Conversar sobre esta questão" })).toBeNull();
  });

  test("test_subject_dashboard_has_create_with_ai_shortcut_with_subject_preselected", async () => {
    await open("/aprender/s1");
    await fireEvent.press(await screen.findByRole("button", { name: "Criar com IA" }));
    await at("/ia/criar");
    expect(view.getSearchParams()).toMatchObject({ subject_id: "s1" });
    expect(await screen.findByRole("button", { name: "Matéria Probabilidade", selected: true })).toBeTruthy();
  });
});

describe("Comunidades e Rede: Perguntar ao Tutor", () => {
  test("test_message_menu_ask_tutor_only_for_catalog_question_messages_and_opens_tutor_with_question_id", async () => {
    onClose.mockClear();
    await open("/comunidades/menu-sem-questao");
    await screen.findByText("Opções da mensagem");
    expect(screen.queryByRole("button", { name: "Perguntar ao Tutor" })).toBeNull();

    await open("/comunidades/menu");
    await fireEvent.press(await screen.findByRole("button", { name: "Perguntar ao Tutor" }));
    expect(onClose).toHaveBeenCalled(); // a folha fecha antes de trocar de aba
    await at("/ia/tutor");
    expect(screen).toHaveSearchParams({ question_id: "q1" });
    expect(await screen.findByText("Qual é P(A|B)?")).toBeTruthy();
    await press("Conversar sobre esta questão");
    await at("/ia/tutor/c9");
    expect(convBodies()).toEqual([{ question_id: "q1" }]);
  });

  test("test_post_card_ask_tutor_on_question_post", async () => {
    await open("/rede/texto");
    await screen.findByText("Alguém explica?");
    expect(screen.queryByRole("button", { name: "Perguntar ao Tutor" })).toBeNull();

    await open("/rede/questao");
    await fireEvent.press(await screen.findByRole("button", { name: "Perguntar ao Tutor" }));
    await at("/ia/tutor");
    // A questão de publicação não tem id de catálogo: só o enunciado e as alternativas, sem gabarito.
    const { text } = view.getSearchParams() as { text: string };
    expect(text).toContain("Quanto é 2 + 2?");
    expect(text).toContain("B) 4");
    expect(text).not.toContain("Soma simples.");
    await press("Conversar sobre esta questão");
    await at("/ia/tutor/c9");
    expect(convBodies()).toEqual([{}]); // sem question_id: não é do catálogo
    // O texto espera no campo, para a pessoa conferir; nada foi enviado.
    expect((await screen.findByLabelText("Escreva sua pergunta")).props.value).toContain("Quanto é 2 + 2?");
    expect(apiMock.mock.calls.some(([p]) => String(p).endsWith("/messages"))).toBe(false);
  });

  test("test_ask_tutor_without_consent_goes_to_consent_then_continues", async () => {
    accepted = false;
    await open("/comunidades/menu");
    await fireEvent.press(await screen.findByRole("button", { name: "Perguntar ao Tutor" }));
    // Sem o aceite o Tutor leva ao hub, onde está o cartão dos termos.
    await at("/ia");
    expect(await screen.findByText("Antes de usar a IA")).toBeTruthy();
    expect(convBodies()).toEqual([]);
    await press("Aceitar e continuar");
    // Aceitou: segue para o Tutor com a MESMA questão.
    await at("/ia/tutor");
    expect(screen).toHaveSearchParams({ question_id: "q1" });
    expect(await screen.findByText("Qual é P(A|B)?")).toBeTruthy();
    await press("Conversar sobre esta questão");
    await at("/ia/tutor/c9");
    expect(convBodies()).toEqual([{ question_id: "q1" }]);
    expect(iaStack()).toEqual(["index", "tutor/index", "tutor/[id]"]);
  });
});

describe("navegação entre abas", () => {
  test("test_cross_tab_pushes_to_ia_use_with_anchor_and_back_goes_to_ia_index", async () => {
    // Do painel da matéria (aba Aprender) para Criar com IA.
    await open("/aprender/s1");
    await fireEvent.press(await screen.findByRole("button", { name: "Criar com IA" }));
    await at("/ia/criar");
    expect(iaStack()).toEqual(["index", "criar/index"]);
    await press("Voltar");
    await at("/ia");

    // Da mensagem de um canal (aba Comunidades) para o Tutor.
    await open("/comunidades/menu");
    await fireEvent.press(await screen.findByRole("button", { name: "Perguntar ao Tutor" }));
    await at("/ia/tutor");
    expect(iaStack()).toEqual(["index", "tutor/index"]);
    await press("Voltar");
    await at("/ia");

    // De uma publicação (aba Rede) para o Tutor.
    await open("/rede/questao");
    await fireEvent.press(await screen.findByRole("button", { name: "Perguntar ao Tutor" }));
    await at("/ia/tutor");
    expect(iaStack()).toEqual(["index", "tutor/index"]);
    await press("Voltar");
    await at("/ia");
  });
});

/** Como no app (`RootRoutes`): `sessao` fica ao lado das abas numa pilha raiz, não dentro delas. */
describe("da sessão de questões para o Tutor", () => {
  const stackRoot = () => (
    <QueryClientProvider client={client}>
      <ThemeProvider scheme="light">
        <Stack screenOptions={{ headerShown: false }} />
      </ThemeProvider>
    </QueryClientProvider>
  );
  const QUEUE = JSON.stringify(["q1", "q2"].map((questionId) => ({ questionId, topicName: "Condicional", kind: "new", subjectId: "s1" })));
  type State = { routes: { name: string }[] };
  const rootStack = () => {
    const state = view.getRouterState() as unknown as { routes: { state?: State }[] };
    return state.routes[0].state!.routes.map((r) => r.name);
  };

  /** Aprender > sessão > responde a 1ª de 2 questões > Perguntar ao Tutor. */
  const askFromSession = async () => {
    view = await renderRouter({ ...routes, _layout: stackRoot }, { initialUrl: "/aprender/s1" });
    await screen.findByRole("button", { name: "Criar com IA" });
    await act(async () => router.push({ pathname: "/sessao", params: { queue: QUEUE } }));
    await fireEvent.press(await screen.findByText("0,48"));
    await screen.findByText("Errado");
    await fireEvent.press(await screen.findByRole("button", { name: "Perguntar ao Tutor" }));
  };
  const backInSession = async () => {
    await at("/sessao");
    expect(rootStack()).toEqual(["(tabs)", "sessao"]); // sem outra instância das abas por cima
    // A sessão é a mesma, respondida e no meio do caminho.
    expect(await screen.findByText("Questão 1 de 2")).toBeTruthy();
    expect(screen.getByText("Errado")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Próxima" })).toBeTruthy();
  };

  test("Voltar do Tutor retorna à sessão no ponto em que estava, inclusive depois de conversar", async () => {
    await askFromSession();
    await at("/ia/tutor");
    await press("Voltar");
    await backInSession();

    await press("Perguntar ao Tutor");
    await at("/ia/tutor");
    await fireEvent.press(await screen.findByRole("button", { name: "Matéria Probabilidade", selected: true }));
    await press("Conversar sobre esta questão");
    await at("/ia/tutor/c9");
    await press("Voltar");
    await at("/ia/tutor");
    await press("Voltar");
    await backInSession();
    await press("Fechar");
    await at("/aprender/s1");
  });

  test("sem o aceite: passa pelos termos, segue com a questão, e o voltar do sistema chega à sessão", async () => {
    accepted = false;
    await askFromSession();
    await at("/ia");
    await screen.findByText("Antes de usar a IA");
    await press("Aceitar e continuar");
    await at("/ia/tutor");
    expect(screen).toHaveSearchParams({ question_id: "q1", subject_id: "s1" });
    await press("Voltar");
    await at("/ia");
    await act(async () => router.back());
    await backInSession();
  });
});

describe("pedido pendente e falhas", () => {
  /** Recusa por falta de aceite: a pergunta fica esperando no hub. */
  const askWithoutConsent = async () => {
    accepted = false;
    await open("/comunidades/menu");
    await fireEvent.press(await screen.findByRole("button", { name: "Perguntar ao Tutor" }));
    await at("/ia");
    await screen.findByText("Antes de usar a IA");
  };
  /** Aceita no hub e espera os cartões abrirem: daqui em diante o hub já teria seguido, se fosse seguir. */
  const acceptAndStayOnHub = async () => {
    await press("Aceitar e continuar");
    await screen.findByTestId("hub-card-tutor");
    await waitFor(() => expect(screen.queryByText("Antes de usar a IA")).toBeNull());
    await at("/ia");
    expect(iaStack()).toEqual(["index"]);
  };

  test("o botão dos termos numa geração falha não arma pergunta: depois do aceite fica no hub", async () => {
    accepted = false;
    await open("/ia/criar/g1");
    // O aparelho entrega o evento do toque ao `onPress`.
    await fireEvent.press(await screen.findByRole("button", { name: "Ir aos termos da IA" }), { nativeEvent: {} });
    await at("/ia");
    await screen.findByText("Antes de usar a IA");
    await acceptAndStayOnHub();
  });

  test("sair da tela de consentimento sem aceitar descarta a pergunta", async () => {
    await askWithoutConsent();
    await act(async () => router.navigate("/aprender"));
    await at("/aprender");
    await act(async () => router.navigate("/ia"));
    await at("/ia");
    await acceptAndStayOnHub();
  });

  test("sair da conta descarta a pergunta pendente", async () => {
    function SignOut() {
      const { signOut } = useSession();
      return <Button label="Sair" onPress={() => void signOut()} />;
    }
    await renderScreen(<SignOut />);
    stashAsk({ text: "texto de um post só para seguidores" });
    await press("Sair");
    await act(async () => {});
    expect(takeAsk()).toBeNull();
  });

  test("questão que não carrega mostra o erro, permite repetir e não deixa conversar", async () => {
    questionFails = true;
    await open("/ia/tutor?question_id=q1");
    expect(await screen.findByText("Não foi possível carregar a questão.")).toBeTruthy();
    expect(screen.queryByText("Carregando a questão…")).toBeNull();
    expect(screen.queryByText(/O Tutor conhece esta questão/)).toBeNull();
    const talk = screen.getByRole("button", { name: "Conversar sobre esta questão" });
    expect(talk).toBeDisabled();
    await fireEvent.press(talk);
    expect(convBodies()).toEqual([]);

    questionFails = false;
    await press("Tentar de novo");
    expect(await screen.findByText("Qual é P(A|B)?")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Conversar sobre esta questão" })).not.toBeDisabled();
  });
});
