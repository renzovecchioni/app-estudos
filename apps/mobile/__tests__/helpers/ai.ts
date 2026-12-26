import type { AiConsent, AiPreferences, AiUsage, ConversationOut, Me, TutorMessageOut } from "@/api/types";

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
  terms_version: "2026-12",
  accepted_at: "2026-12-20T12:00:00Z",
  revoked_at: null,
  use_history: false,
  can_use_history: true,
  text_version: "2026-12",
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
  created_at: "2026-12-26T10:00:00Z",
  ...over,
});
