import { render, screen } from "@testing-library/react-native";
import { Pressable, StyleSheet, Switch, Text, TextInput, View } from "react-native";

import { api } from "@/api/client";
import CanalScreen from "@/app/(tabs)/comunidades/[id]/canal/[channelId]";
import ComunidadesScreen from "@/app/(tabs)/comunidades/index";
import AprenderScreen from "@/app/(tabs)/aprender/index";
import IaScreen from "@/app/(tabs)/ia/index";
import TutorChatScreen from "@/app/(tabs)/ia/tutor/[id]";
import TutorListScreen from "@/app/(tabs)/ia/tutor/index";
import RedeScreen from "@/app/(tabs)/rede/index";
import PostScreen from "@/app/(tabs)/rede/post/[id]";
import VoceScreen from "@/app/(tabs)/voce/index";
import SessaoScreen from "@/app/sessao";
import { SegmentedControl } from "@/ui/SegmentedControl";
import { tokens } from "@/ui/tokens";

import { unlabeledControls } from "./helpers/a11y";
import { conversation, consent, me, tutorMessage, usage } from "./helpers/ai";
import { renderScreen } from "./helpers/render";

const mockParams: Record<string, string> = {};
jest.mock("expo-router", () => {
  const React = require("react");
  const router = { replace: jest.fn(), push: jest.fn(), back: jest.fn(), dismissTo: jest.fn(), setParams: jest.fn(), canGoBack: () => true };
  return {
    useRouter: () => router,
    useLocalSearchParams: () => mockParams,
    useFocusEffect: (effect: () => void | (() => void)) => React.useEffect(effect, [effect]),
  };
});
jest.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock("@/api/client", () => ({
  ...jest.requireActual("@/api/client"),
  api: jest.fn(),
  getAccessToken: jest.fn(),
  renewAccessToken: jest.fn(),
}));

// --- o próprio verificador ---------------------------------------------------------------------

describe("unlabeledControls", () => {
  test("acusa controle pressionável sem papel ou sem nome, e campo ou interruptor sem rótulo", async () => {
    await render(
      <View>
        <Pressable testID="sem-papel" onPress={() => {}}>
          <Text>Abrir</Text>
        </Pressable>
        <Pressable testID="sem-nome" accessibilityRole="button" onPress={() => {}}>
          <View />
        </Pressable>
        <Text testID="texto-clicavel" onPress={() => {}}>
          ver mais
        </Text>
        <TextInput testID="campo" placeholder="Buscar" />
        <Switch testID="interruptor" />
      </View>,
    );
    expect(unlabeledControls(screen)).toEqual([
      "View#sem-papel: sem accessibilityRole",
      "View#sem-nome: sem nome acessível",
      "Text#texto-clicavel: sem accessibilityRole",
      "TextInput#campo: sem nome acessível",
      "RCTSwitch#interruptor: sem nome acessível",
    ]);
  });

  test("aceita nome por rótulo ou pelo texto de dentro e ignora o que o leitor de tela não vê", async () => {
    await render(
      <View>
        <Pressable accessibilityRole="button" onPress={() => {}}>
          <View>
            <Text>Abrir</Text>
          </View>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Fechar" onPress={() => {}} />
        <Pressable accessible={false} onPress={() => {}} />
        <View aria-hidden>
          <Pressable onPress={() => {}} />
        </View>
        <TextInput accessibilityLabel="Buscar" />
        <Switch accessibilityLabel="Lembrete" />
      </View>,
    );
    expect(unlabeledControls(screen)).toEqual([]);
  });
});

// --- as telas ----------------------------------------------------------------------------------

const author = { id: "u2", username: "bia", display_name: "Bia Lima", avatar_file_id: null };
const post = {
  id: "p1",
  author,
  kind: "doubt",
  title: "Probabilidade condicional",
  body: "Alguém explica P(A|B)?",
  visibility: "public",
  audience: "public",
  subject: { id: "s1", name: "Matemática" },
  topic: null,
  attachments: [],
  question: null,
  achievement: null,
  support_count: 1,
  comment_count: 1,
  answer_count: 0,
  supported_by_me: false,
  saved_by_me: false,
  status: "visible",
  created_at: "2026-12-23T10:00:00Z",
};
const comment = {
  id: "cm1",
  post_id: "p1",
  parent_id: null,
  author,
  body: "O universo passa a ser B.",
  mark: null,
  status: "visible",
  created_at: "2026-12-23T11:00:00Z",
  replies: [],
};
const stat = { id: "s1", name: "Matemática", is_catalog: true };

const ROUTES: Record<string, unknown> = {
  "/me": me({ profile_visibility: "public" }),
  "/feed?tab=for_you&page=0": { items: [post], next_cursor: null, next_page: null },
  "/feed?tab=following": { items: [], next_cursor: null, next_page: null },
  "/follow-requests": [],
  "/posts/p1": post,
  "/posts/p1/comments": { items: [comment], next_cursor: null },
  "/communities?scope=mine": {
    items: [{ id: "k1", name: "ENEM 2027", description: null, category: "enem", visibility: "public", join_policy: "open", image_file_id: null, member_count: 12, my_role: "member", my_status: "active" }],
    pending: [],
    next_cursor: null,
  },
  "/invitations": [],
  "/communities/k1": {
    id: "k1", name: "ENEM 2027", description: null, category: "enem", visibility: "public", join_policy: "open",
    image_file_id: null, member_count: 12, my_role: "member", my_status: "active",
    channels: [{ id: "c1", name: "geral", topic: null, visibility: "public" }],
  },
  "/channels/c1/messages": {
    items: [{ id: "m1", channel_id: "c1", author, body: "Oi, turma", created_at: "2026-12-23T10:00:00Z", attachments: [], reply_to: null, question: null, mentions: [], mentions_me: false, reactions: {}, my_reactions: [], status: "ok" }],
    next_cursor: null,
  },
  "/learn/subjects": [{ subject_id: "s1", name: "Matemática", progress: 0.5, studied_seconds: 600, accuracy: 0.75 }],
  "/ai/usage": usage(),
  "/ai/consent": consent(),
  "/ai/conversations": { items: [conversation({ message_count: 2 })], next_cursor: null },
  "/ai/conversations/c1": {
    ...conversation({ message_count: 2, subject_id: "s1" }),
    messages: [tutorMessage(), tutorMessage({ id: "m2", role: "assistant", content: "Resposta", ai_generated: true })],
  },
  "/materials?subject_id=s1": { items: [], next_cursor: null },
  "/today": { subject_id: "s1", exam_date: null, days_to_exam: null, exam_title: null, daily_minutes: 20, minutes: { review: 5, new: 10, correction: 5 }, review: [], new: [], correction: [] },
  "/subjects": [stat],
  "/enrollments": [{ subject_id: "s1", daily_minutes: 20 }],
  "/settings": { daily_goal_minutes: 20, streak_enabled: true, reminders_enabled: false, reminder_time: "19:00" },
  "/activity/streak": { current: 4, longest: 9, active_days_total: 15, today: { date: "2026-12-21", studied_seconds: 600, questions_answered: 2, active: true, goal_met: false }, goal_minutes: 20, min_seconds: 300, min_questions: 5 },
  "/profiles/ana": { id: "u1", username: "ana", followers_count: 1, following_count: 1, posts_count: 1 },
  "/questions/q1": { id: "q1", topic_id: "t1", statement: "Qual é P(A|B)?", choices: ["0,3", "0,48"], source: "teste", license: null },
};

// Rotas sem resposta: a tela esconderia os controles que dependem delas e o teste passaria sem vê-los.
const asked: string[] = [];
beforeEach(() => {
  asked.length = 0;
  Object.keys(mockParams).forEach((k) => delete mockParams[k]);
  (api as jest.Mock).mockImplementation(async (path: string) => {
    if (path in ROUTES) return ROUTES[path];
    const bare = path.split("?")[0];
    if (bare in ROUTES) return ROUTES[bare];
    asked.push(path);
    throw new Error(`rota inesperada ${path}`);
  });
});

const SCREENS: [string, () => React.ReactElement, Record<string, string>, string | RegExp][] = [
  ["Rede", () => <RedeScreen />, {}, "Alguém explica P(A|B)?"],
  ["Comunidades", () => <ComunidadesScreen />, {}, "ENEM 2027"],
  ["Aprender", () => <AprenderScreen />, {}, "Matemática"],
  ["IA", () => <IaScreen />, {}, "Tutor IA"],
  ["Você", () => <VoceScreen />, {}, "Sequência atual 4 dias"],
  ["sessão", () => <SessaoScreen />, { queue: JSON.stringify([{ questionId: "q1", topicName: "Condicional", kind: "new" }]) }, "Qual é P(A|B)?"],
  ["post", () => <PostScreen />, { id: "p1" }, "O universo passa a ser B."],
  ["canal", () => <CanalScreen />, { id: "k1", channelId: "c1" }, "Oi, turma"],
  ["Tutor (lista)", () => <TutorListScreen />, {}, "Probabilidade condicional"],
  ["Tutor (conversa)", () => <TutorChatScreen />, { id: "c1" }, "Resposta"],
];

test.each(SCREENS)("%s: todo controle tem papel e nome", async (_name, ui, params, ready) => {
  Object.assign(mockParams, params);
  await renderScreen(ui());
  expect(await screen.findByText(ready)).toBeTruthy();
  expect(asked).toEqual([]);
  expect(unlabeledControls(screen)).toEqual([]);
});

test("cada opção do controle segmentado tem alvo de toque de pelo menos 44", async () => {
  await render(<SegmentedControl options={[{ value: "a", label: "Para você" }]} value="a" onChange={() => {}} />);
  expect(StyleSheet.flatten(screen.getByRole("tab").props.style).minHeight).toBeGreaterThanOrEqual(tokens.touch.min);
});
