import type { AiConsent, AiPreferences, AiUsage, ConversationOut, GenerationKind, GenerationOut, Me, RecordingDetail, TutorMessageOut } from "@/api/types";

const day = "2026-12-26T03:00:00Z"; // meia-noite em São Paulo
const month = "2027-01-01T03:00:00Z";

export const usage = (over: Partial<AiUsage> = {}): AiUsage => ({
  provider: "anthropic",
  is_test: false,
  available: true,
  daily_chat: { used: 3, limit: 40, resets_at: day },
  daily_generations: { used: 1, limit: 10, resets_at: day },
  monthly_tokens: { used: 12000, limit: 1500000, resets_at: month },
  monthly_recording_minutes: { used: 45, limit: 600, resets_at: month },
  ...over,
});

export const consent = (over: Partial<AiConsent> = {}): AiConsent => ({
  accepted: true,
  terms_version: "2026-12-26",
  accepted_at: "2026-12-20T12:00:00Z",
  revoked_at: null,
  use_history: false,
  can_use_history: true,
  text_version: "2026-12-26",
  text:
    "Para usar a IA do app, saiba como ela funciona.\n- O que você envia é enviado a um provedor externo de IA (Anthropic).\n" +
    "- O áudio de uma aula gravada é transcrito no servidor do app.",
  ...over,
});

export const preferences = (over: Partial<AiPreferences> = {}): AiPreferences => ({
  styles: [],
  education_level: null,
  notes: null,
  ...over,
});

export const me = (over: Partial<Me> = {}): Me => ({
  id: "u1",
  email: "a@x.com",
  birth_date: "1990-01-01",
  username: "ana",
  display_name: "Ana",
  bio: null,
  timezone: "America/Sao_Paulo",
  profile_visibility: "private",
  avatar_file_id: null,
  interests: [],
  is_restricted_minor: false,
  ...over,
});

// --- Tutor -----------------------------------------------------------------------------------

export const conversation = (over: Partial<ConversationOut> = {}): ConversationOut => ({
  id: "c1",
  subject_id: null,
  question_id: null,
  title: "Probabilidade condicional",
  message_count: 0,
  created_at: "2026-12-26T10:00:00Z",
  updated_at: "2026-12-26T10:00:00Z",
  ...over,
});

export const tutorMessage = (over: Partial<TutorMessageOut> = {}): TutorMessageOut => ({
  id: "m1",
  role: "user",
  content: "Oi",
  mode: "free",
  hint_level: null,
  ai_generated: false,
  model: null,
  files: [],
  client_id: null,
  created_at: "2026-12-26T10:00:00Z",
  ...over,
});

// --- Criar materiais -------------------------------------------------------------------------

export const generation = (over: Partial<GenerationOut> = {}): GenerationOut => ({
  id: "g1",
  kind: "summary",
  status: "ready",
  subject_id: "s1",
  topic_id: null,
  count: null,
  error_code: null,
  sources_used: [],
  saved_material_ids: [],
  ai_generated: true,
  created_at: "2026-12-26T10:00:00Z",
  finished_at: "2026-12-26T10:01:00Z",
  expires_at: "2027-01-25T10:00:00Z",
  ...over,
});

/** Texto hostil de propósito: tem de aparecer literal (sem HTML, Markdown nem link). */
export const HOSTILE = "<script>alert(1)</script> **negrito** [link](https://evil.example)";

/** Um resultado válido por tipo, com texto hostil em cada campo de texto. */
export const RESULTS: Record<GenerationKind, unknown> = {
  summary: { title: `Resumo ${HOSTILE}`, sections: [{ heading: "Ideia central", text: `Texto ${HOSTILE}` }] },
  guide: { title: "Guia de estudo", sections: [{ heading: "Passo 1", text: "Leia o capítulo." }] },
  exam_review: {
    title: "Revisão da prova",
    sections: [{ heading: "Pontos", text: "Revise os limites." }],
    checklist: ["Refazer a lista 3", `Conferir ${HOSTILE}`],
  },
  flashcards: {
    cards: [
      { front: `Frente ${HOSTILE}`, back: "Verso um" },
      { front: "Frente dois", back: "Verso dois" },
    ],
  },
  mindmap: {
    root: {
      label: `Probabilidade ${HOSTILE}`,
      children: [
        { label: "Eventos", children: [{ label: "Independentes", children: [] }] },
        { label: "Condicional", children: [{ label: "Bayes", children: [] }] },
      ],
    },
  },
  exercises: {
    items: [
      {
        statement: `Quanto é P(A|B)? ${HOSTILE}`,
        choices: ["Um", "Dois", "Três"],
        answer_index: 1,
        explanation: `Porque sim ${HOSTILE}`,
      },
    ],
  },
  simulado: {
    items: [
      { statement: "Questão do simulado", choices: ["a", "b"], answer_index: 0, explanation: "Explicação do simulado" },
    ],
  },
};

// --- Gravar aula -----------------------------------------------------------------------------

export const recording = (over: Partial<RecordingDetail> = {}): RecordingDetail => ({
  id: "r1",
  subject_id: "s1",
  title: "Aula de 26/12/2026",
  status: "created",
  duration_ms: null,
  retention_days: 30,
  delete_after: null,
  error_code: null,
  retryable: false,
  created_at: "2026-12-26T10:00:00Z",
  notes: [],
  output: null,
  ...over,
});
