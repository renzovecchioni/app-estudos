// Espelha os schemas da API (apps/api/src/estudos/modules/*/schemas.py).

export type TokenOut = { access_token: string; refresh_token: string; token_type: string };

export type Subject = {
  id: string;
  name: string;
  is_catalog: boolean;
  topic_count: number;
  /** Assuntos que casaram com a busca (vazio sem busca ou se casou só pelo nome). */
  matched_topics: string[];
};
export type Topic = { id: string; subject_id: string; name: string };
export type Enrollment = { subject_id: string; daily_minutes: number };

export type Question = {
  id: string;
  topic_id: string;
  statement: string;
  choices: string[];
  source: string;
  license: string | null;
};

export type AttemptOut = {
  id: string;
  is_correct: boolean;
  correct_answer: string;
  short_solution: string;
  mistake_id: string | null;
  review_stage: number;
  next_review_at: string;
};

export type Solution = {
  question_id: string;
  correct_answer: string;
  short_solution: string;
  step_solution: string | null;
};

export type Minutes = { review: number; new: number; correction: number };
export type ReviewItem = {
  topic_id: string;
  topic_name: string;
  due_at: string;
  question_id: string | null;
};
export type NewItem = { question_id: string; topic_id: string };
export type CorrectionItem = {
  mistake_id: string;
  topic_id: string;
  topic_name: string;
  question_id: string;
};
export type Today = {
  subject_id: string;
  exam_date: string | null;
  days_to_exam: number | null;
  exam_title: string | null;
  daily_minutes: number;
  minutes: Minutes;
  review: ReviewItem[];
  new: NewItem[];
  correction: CorrectionItem[];
};

export type Mistake = {
  id: string;
  attempt_id: string;
  question_id: string;
  topic_id: string;
  topic_name: string;
  note: string | null;
  confirmed_at: string | null;
  created_at: string;
};

export type TopicStat = {
  topic_id: string;
  topic_name: string;
  subject_id: string;
  subject_name: string;
  attempts: number;
  correct: number;
  correct_without_hint: number;
  accuracy: number;
};
export type FirstTryRate = { total: number; correct: number; rate: number | null };

/** Resumo de uma matéria matriculada (GET /learn/subjects). `null` = ainda sem dado. */
export type SubjectCard = {
  subject_id: string;
  name: string;
  is_catalog: boolean;
  exam_date: string | null;
  daily_minutes: number;
  topic_count: number;
  studied_seconds: number;
  answered: number;
  correct: number;
  accuracy: number | null;
  progress: number | null;
};

export type OverviewPeriod = "week" | "month" | "all";

export type SubjectOverview = {
  period: OverviewPeriod;
  studied_seconds_total: number;
  studied_seconds_last_7d: number;
  answered: number;
  correct: number;
  incorrect: number;
  accuracy: number | null;
  first_try: { total: number; correct: number; rate: number | null };
  topics: {
    topic_id: string;
    name: string;
    answered: number;
    correct: number;
    accuracy: number | null;
    progress: number | null;
  }[];
  series: { granularity: "day" | "month"; points: { date: string; seconds: number }[] };
};

export type QuestionScope = "new" | "wrong" | "saved" | "all";

/** Questão para praticar (GET /learn/subjects/{id}/questions): sem gabarito. */
export type ScopedQuestion = {
  id: string;
  topic_id: string;
  topic_name: string;
  statement: string;
  choices: string[];
  source: string;
  license: string | null;
  saved: boolean;
};

export type AttemptItem = {
  id: string;
  question_id: string;
  topic_name: string;
  statement: string;
  answer: string;
  is_correct: boolean;
  created_at: string;
};

/** O que o usuário pode criar (`POST /materials`). */
export type MaterialKind = "note" | "link" | "pdf" | "image";
/**
 * O que a API devolve: além dos tipos criados à mão, o que a IA gera (`mindmap`, `exercises`). A tela
 * trata o desconhecido com um rótulo seguro, então um tipo novo no servidor nunca derruba a lista.
 */
export type MaterialKindOut = MaterialKind | "mindmap" | "exercises";

export type Material = {
  id: string;
  subject_id: string;
  kind: MaterialKindOut;
  title: string;
  body: string | null;
  url: string | null;
  file_id: string | null;
  /**
   * `post` = copiado de uma publicação da Rede (`source_label` = "@autor"); `message` = copiado de
   * uma mensagem de canal ("@autor · #canal").
   */
  origin: "own" | "post" | "message" | "ai" | "recording";
  source_label: string | null;
  /** Material gerado pela IA (resposta do Tutor salva, geração, gravação): leva o selo "Gerado por IA". */
  ai_generated?: boolean;
  created_at: string;
};

export type Flashcard = {
  id: string;
  subject_id: string;
  front: string;
  back: string;
  /** Cartão gerado pela IA (criação de material): leva o selo "Gerado por IA". */
  ai_generated?: boolean;
  created_at: string;
};

export type Me = {
  id: string;
  email: string;
  birth_date: string | null;
  username: string | null;
  display_name: string | null;
  bio: string | null;
  timezone: string;
  profile_visibility: "private" | "followers" | "public";
  avatar_file_id: string | null;
  interests: string[];
  is_restricted_minor: boolean;
};

export type ProfilePatch = Partial<
  Pick<Me, "username" | "display_name" | "bio" | "birth_date" | "timezone" | "profile_visibility" | "interests">
>;

export type Exam = {
  id: string;
  subject_id: string;
  subject_name: string;
  title: string;
  exam_date: string;
  /** data - hoje local; negativo = já passou */
  days_left: number;
};

export type ExamScope = "upcoming" | "past" | "all";

export type Settings = {
  daily_goal_minutes: number;
  streak_enabled: boolean;
  reminders_enabled: boolean;
  reminder_time: string;
};

export type DayOut = {
  date: string;
  studied_seconds: number;
  questions_answered: number;
  /** cumpriu a regra de dia ativo (estudo ou questões) */
  active: boolean;
  goal_met: boolean;
};

export type Streak = {
  current: number;
  longest: number;
  active_days_total: number;
  today: DayOut;
  goal_minutes: number;
  min_seconds: number;
  min_questions: number;
};

export type SubjectLine = {
  subject_id: string;
  name: string;
  studied_seconds: number;
  answered: number;
  correct: number;
  accuracy: number | null;
};

export type GlobalOverview = {
  period: OverviewPeriod;
  studied_seconds_total: number;
  studied_seconds_last_7d: number;
  answered: number;
  correct: number;
  incorrect: number;
  accuracy: number | null;
  first_try: { total: number; correct: number; rate: number | null };
  series: SubjectOverview["series"];
  subjects: SubjectLine[];
  /** rate nulo = nenhum registro de atividade no período */
  goal: { goal_minutes: number; days_in_period: number; days_met: number; rate: number | null };
};

export type SettingsPatch = Partial<Settings>;

// --- Rede (Fase 4): espelha modules/social, profiles, moderation e files -----------------------

export type PostKind =
  | "text"
  | "doubt"
  | "question"
  | "summary"
  | "material"
  | "achievement"
  | "routine";
/** Audiência escolhida ao publicar. */
export type PostVisibility = "public" | "followers";
/** Audiência efetiva (a mais restrita entre o post e o perfil atual do autor). */
export type PostAudience = "public" | "followers" | "only_author";
/** `em_analise` = oculto pela moderação; só o autor chega a ver o post nesse estado. */
export type PostStatus = "visible" | "em_analise";

export type AuthorOut = {
  id: string;
  username: string | null;
  display_name: string | null;
  /** Só vem quando a foto é legível por quem vê. */
  avatar_file_id: string | null;
};

export type NamedRef = { id: string; name: string };
export type AttachmentOut = { file_id: string; mime: string };

/** `correct_index` e `explanation` só vêm para o autor e para quem já respondeu. */
export type QuestionView = {
  statement: string;
  choices: string[] | null;
  my_answer_index: number | null;
  correct_index: number | null;
  explanation: string | null;
};

export type AchievementType = "streak" | "week_study";
/** Retrato gravado pelo servidor; `unit` = "days" (sequência) ou "minutes" (estudo na semana). */
export type Achievement = {
  type: AchievementType;
  value: number;
  unit: "days" | "minutes";
  computed_at: string;
};

export type PostOut = {
  id: string;
  author: AuthorOut;
  kind: PostKind;
  title: string | null;
  body: string | null;
  visibility: PostVisibility;
  audience: PostAudience;
  subject: NamedRef | null;
  topic: NamedRef | null;
  /** Só vem quando o post tem o selo de uma comunidade que ainda existe. */
  community?: NamedRef;
  attachments: AttachmentOut[];
  question: QuestionView | null;
  achievement: Achievement | null;
  support_count: number;
  comment_count: number;
  answer_count: number;
  supported_by_me: boolean;
  saved_by_me: boolean;
  status: PostStatus;
  /** Publicada a partir de uma resposta da IA. Ausente em resposta antiga: vale falso. */
  ai_generated?: boolean;
  created_at: string;
};

/** Perfil e lista "Salvos" (`next_cursor`). */
export type PostPage = { items: PostOut[]; next_cursor: string | null };
/** `following` pagina por `next_cursor`; `for_you` por `next_page` (0 a 4). */
export type FeedPage = {
  items: PostOut[];
  next_cursor: string | null;
  next_page: number | null;
};
export type FeedTab = "for_you" | "following";

export type QuestionIn = {
  statement: string;
  choices?: string[];
  correct_index?: number;
  explanation?: string;
};

export type PostIn = {
  kind: PostKind;
  title?: string | null;
  body?: string | null;
  visibility: PostVisibility;
  subject_id?: string | null;
  topic_id?: string | null;
  /** Comunidade pública em que o autor é membro ativo. */
  community_id?: string | null;
  attachment_file_ids?: string[];
  question?: QuestionIn;
  achievement_type?: AchievementType;
  /** Resposta do Tutor (do próprio autor) que originou a publicação: o servidor é quem marca `ai_generated`. */
  ai_message_id?: string | null;
  /** Chave de idempotência: repetir a mesma devolve a publicação já criada. */
  client_id?: string;
};

export type AnswerOut = { is_correct: boolean; correct_index: number; explanation: string | null };

export type CommentMark = "helpful" | "accepted";
/** `removido`: apagado (sem autor nem texto, só aparece com respostas); `em_analise`: só o autor vê. */
export type CommentStatus = "visible" | "removido" | "em_analise";

export type CommentOut = {
  id: string;
  post_id: string;
  parent_id: string | null;
  author: AuthorOut | null;
  body: string | null;
  mark: CommentMark | null;
  status: CommentStatus;
  created_at: string;
};
export type CommentThread = CommentOut & { replies: CommentOut[] };
export type CommentPage = { items: CommentThread[]; next_cursor: string | null };

export type Relationship = {
  following: "none" | "pending" | "accepted";
  follows_me: boolean;
  blocked_by_me: boolean;
  is_self: boolean;
};

export type PublicProfile = {
  id: string;
  username: string | null;
  display_name: string | null;
  bio: string | null;
  avatar_file_id: string | null;
  interests: string[];
  followers_count: number;
  following_count: number;
  /** Só os posts que quem visita pode ver. */
  posts_count: number;
  relationship: Relationship;
  visibility: "private" | "followers" | "public";
};

/** Pessoa em pedidos de seguir, seguidores/seguindo e bloqueios. */
export type PersonOut = { id: string; username: string | null; display_name: string | null };
export type PersonPage = { items: PersonOut[]; next_cursor: string | null };
export type FollowState = { status: "accepted" | "pending" };

export type UserHit = { username: string; display_name: string | null; avatar_file_id: string | null };
export type SubjectHit = { id: string; name: string };
export type TopicHit = { id: string; name: string; subject_id: string; subject_name: string };
export type QuestionHit = {
  id: string;
  topic_id: string;
  statement_excerpt: string;
  subject_name: string;
};
export type CommunityHit = { id: string; name: string; category: CommunityCategory; member_count: number };
export type SearchType = "all" | "users" | "posts" | "subjects" | "topics" | "questions" | "communities";
/** Até 10 itens por tipo; o tipo não pedido vem como lista vazia. */
export type SearchOut = {
  users: UserHit[];
  posts: PostOut[];
  subjects: SubjectHit[];
  topics: TopicHit[];
  questions: QuestionHit[];
  /** Só na resposta de `type=communities`. */
  communities?: CommunityHit[];
};

export type ReportTarget = "post" | "comment" | "user" | "message";
export type ReportReason = "spam" | "abuso" | "inadequado" | "menor" | "outro";
export type ReportIn = {
  target_type: ReportTarget;
  target_id: string;
  reason: ReportReason;
  details?: string;
};
export type ReportReceived = { status: "received" };

/** `path` é relativo à API e a assinatura vence em `expires_in` segundos. */
export type FileLink = { path: string; expires_in: number };

// --- Comunidades (Fase 5): espelha modules/communities/schemas.py --------------------------------

export type CommunityCategory =
  | "enem"
  | "vestibular"
  | "concurso"
  | "faculdade"
  | "escola"
  | "idiomas"
  | "tecnologia"
  | "outro";
/** De comunidade e de canal. */
export type CommunityVisibility = "public" | "private";
/** Pública: `open` ou `approval`; privada: sempre `invite`. */
export type JoinPolicy = "open" | "approval" | "invite";
export type Role = "admin" | "moderator" | "member";

export type CommunityOut = {
  id: string;
  name: string;
  description: string | null;
  category: CommunityCategory;
  visibility: CommunityVisibility;
  join_policy: JoinPolicy;
  image_file_id: string | null;
  /** Só membros ativos. */
  member_count: number;
  /** `null` para quem não é membro ativo. */
  my_role: Role | null;
  my_status: "active" | "pending" | null;
};
/** `channels`: só os que eu leio. */
export type CommunityDetail = CommunityOut & { channels: ChannelOut[] };
/** `pending` (meus pedidos de entrada) só vem em `scope=mine`, que não pagina. */
export type CommunityPage = { items: CommunityOut[]; pending: CommunityOut[]; next_cursor: string | null };

export type CommunityIn = {
  name: string;
  description?: string | null;
  category: CommunityCategory;
  visibility: CommunityVisibility;
  /** Obrigatória em pública (`open` ou `approval`). */
  join_policy?: JoinPolicy;
  image_file_id?: string | null;
};
/** Campo ausente não muda; `null` limpa a descrição e a imagem. A visibilidade é imutável. */
export type CommunityPatch = {
  name?: string;
  description?: string | null;
  category?: CommunityCategory;
  join_policy?: "open" | "approval";
  image_file_id?: string | null;
};

/** Resposta de toda mudança de vínculo (entrar, sair, aprovar, papel, remover, banir, convite). */
export type MembershipOut = { status: "none" | "pending" | "active" | "banned"; role: Role | null };

export type MemberOut = AuthorOut & { role: Role; joined_at: string };
export type MemberPage = { items: MemberOut[]; next_cursor: string | null };
/** Pedido de entrada à espera de resposta. */
export type JoinRequestOut = AuthorOut & { requested_at: string };

/** Convite que eu recebi. */
export type InvitationOut = {
  id: string;
  community_id: string;
  community_name: string;
  inviter_username: string | null;
  created_at: string;
};
/** Convite que eu fiz; `username` é o do convidado. */
export type SentInvitationOut = { id: string; community_id: string; username: string; created_at: string };
/** Convite sem resposta, para quem modera. Os nomes são nulos se a pessoa apagou o dela. */
export type PendingInvitationOut = {
  id: string;
  username: string | null;
  inviter_username: string | null;
  /** Fui eu que convidei, ou sou administrador. */
  can_revoke: boolean;
  created_at: string;
};
export type PendingInvitationPage = { items: PendingInvitationOut[]; next_cursor: string | null };

export type ChannelOut = {
  id: string;
  name: string;
  topic: string | null;
  visibility: CommunityVisibility;
};
/** `member_ids` é obrigatória em canal privado (pode ser vazia) e proibida em público. */
export type ChannelIn = {
  name: string;
  topic?: string | null;
  visibility: CommunityVisibility;
  member_ids?: string[];
};
/** `member_ids` só acompanha a troca de público para privado. */
export type ChannelPatch = Partial<ChannelIn>;
/** Canal público não tem lista própria: `public` é verdadeiro e `items`, vazio. */
export type ChannelMembersOut = { items: PersonOut[]; public: boolean };
export type ChannelMembershipOut = { user_id: string; in_channel: boolean };

export type ReactionCode = "like" | "heart" | "laugh" | "party" | "think" | "check";
export type ReactionsOut = {
  reactions: Partial<Record<ReactionCode, number>>;
  my_reactions: ReactionCode[];
};

/** Ao menos um entre texto, anexo e questão. */
export type MessageIn = {
  body?: string | null;
  attachment_file_ids?: string[];
  reply_to_id?: string | null;
  question_id?: string | null;
};
export type MessageAttachmentOut = AttachmentOut & { position: number };
/** A mensagem original existe, mas eu não a leio. */
export type ReplyUnavailable = { unavailable: true };
export type ReplyOut = { id: string; author_username: string | null; excerpt: string | null };
export type MessageOut = ReactionsOut & {
  id: string;
  channel_id: string;
  author: AuthorOut;
  body: string | null;
  created_at: string;
  attachments: MessageAttachmentOut[];
  reply_to: ReplyOut | ReplyUnavailable | null;
  /** Questão do catálogo, sem alternativas nem gabarito. */
  question: { id: string; statement: string; subject_name: string } | null;
  mentions: { user_id: string; username: string }[];
  mentions_me: boolean;
  /** `em_analise` só chega ao autor. */
  status: "ok" | "em_analise";
};
/** Da mais nova à mais antiga. */
export type MessagePage = { items: MessageOut[]; next_cursor: string | null };

// --- IA (Fase 6) -------------------------------------------------------------------------------
// Espelham `apps/api/src/estudos/modules/ai/schemas.py`. Todo texto de IA e do usuário é texto puro.

export type AiMeter = { used: number; limit: number; resets_at: string };
export type AiUsage = {
  provider: string;
  /** Provedor `echo`: a saída não vem de uma IA real. */
  is_test: boolean;
  /** Falso sem chave: as rotas que chamam o modelo respondem 503. */
  available: boolean;
  daily_chat: AiMeter;
  daily_generations: AiMeter;
  monthly_tokens: AiMeter;
  monthly_recording_minutes: AiMeter;
};
/** Qual cota o 429 `quota_exceeded` esgotou. */
export type AiQuotaKey = "daily_chat" | "daily_generations" | "monthly_tokens" | "monthly_recording_minutes";

export type AiConsent = {
  /** Consentimento ativo (existe e não foi revogado). */
  accepted: boolean;
  terms_version: string | null;
  accepted_at: string | null;
  revoked_at: string | null;
  /** Sempre falso se `can_use_history` for falso. */
  use_history: boolean;
  /** Só adulto com data de nascimento informada (menor restrito nunca liga o histórico). */
  can_use_history: boolean;
  text_version: string;
  text: string;
};
export type AiConsentIn = { accept: true; use_history: boolean };

export type LearningStyle = "concise" | "deep" | "proofs" | "examples" | "visual" | "commented";
export type EducationLevel = "fundamental" | "medio" | "superior";
export type AiPreferences = {
  styles: LearningStyle[];
  education_level: EducationLevel | null;
  notes: string | null;
};
/** PUT descreve o conjunto inteiro: campo ausente volta ao padrão. */
export type AiPreferencesIn = AiPreferences;

// Tutor
export type TutorMode = "free" | "explain" | "steps" | "hint" | "similar" | "topic" | "check";
export type ConversationIn = { subject_id?: string | null; question_id?: string | null };
export type ConversationOut = {
  id: string;
  subject_id: string | null;
  question_id: string | null;
  title: string;
  message_count: number;
  created_at: string;
  updated_at: string;
};
export type ConversationPage = { items: ConversationOut[]; next_cursor: string | null };
/** `hint_level` vale somente, e sempre, no modo `hint`. Sem texto, só com anexo. */
export type TutorMessageIn = {
  text?: string;
  mode?: TutorMode;
  hint_level?: 1 | 2 | 3 | null;
  file_ids?: string[];
  material_ids?: string[];
  /** Chave de idempotência: repetir a mesma devolve a troca já gravada (409 `in_progress` se ainda roda). */
  client_id?: string;
};
export type TutorMessageFile = { id: string; mime: string };
export type TutorMessageOut = {
  id: string;
  role: "user" | "assistant";
  content: string;
  mode: TutorMode | null;
  hint_level: number | null;
  ai_generated: boolean;
  model: string | null;
  files: TutorMessageFile[];
  /** O do envio, só na pergunta do aluno. */
  client_id: string | null;
  created_at: string;
};
export type ConversationDetail = ConversationOut & { messages: TutorMessageOut[] };
export type SentTutorMessage = {
  user_message: TutorMessageOut;
  assistant_message: TutorMessageOut;
  /** Fontes que o contexto incluiu, em texto curto ("matéria", "3 erros recentes"). */
  sources_used: string[];
  usage: { model: string; input_tokens: number; output_tokens: number };
  /** A resposta parou no limite de tamanho. */
  truncated: boolean;
  /** Só o começo do PDF anexado foi lido. */
  pdf_truncated: boolean;
};
export type SaveToSubjectIn = { subject_id: string; title?: string | null };

/** Material salvo pela IA: um `Material` com `ai_generated`. */
export type AiMaterial = Material & { ai_generated: boolean };

// Geração de material
export type GenerationKind = "summary" | "flashcards" | "mindmap" | "exercises" | "simulado" | "guide" | "exam_review";
export type GenerationStatus = "queued" | "running" | "ready" | "failed" | "saved" | "cancelled";
export type GenerationIn = {
  kind: GenerationKind;
  subject_id: string;
  topic_id?: string | null;
  material_ids?: string[];
  free_text?: string | null;
  recording_id?: string | null;
  count?: number | null;
};
export type GenerationCreated = { id: string; status: GenerationStatus };
export type GenerationOut = {
  id: string;
  kind: GenerationKind;
  status: GenerationStatus;
  subject_id: string;
  topic_id: string | null;
  count: number | null;
  /** Só em `failed`: refused, provider_error, timeout, unavailable, invalid_output, output_too_long, busy,
   * source_missing, source_unreadable, consent_required ou internal_error. */
  error_code: string | null;
  sources_used: string[];
  saved_material_ids: string[];
  ai_generated: true;
  created_at: string;
  finished_at: string | null;
  expires_at: string;
};
export type DocumentResult = { title: string; sections: { heading: string; text: string }[] };
export type ExamReviewResult = DocumentResult & { checklist: string[] };
export type FlashcardsResult = { cards: { front: string; back: string }[] };
export type MindmapNode = { label: string; children: MindmapNode[] };
export type MindmapResult = { root: MindmapNode };
export type ExerciseItem = { statement: string; choices: string[]; answer_index: number; explanation: string };
export type ExercisesResult = { items: ExerciseItem[] };
export type GenerationResult = DocumentResult | ExamReviewResult | FlashcardsResult | MindmapResult | ExercisesResult;
export type GenerationDetail = GenerationOut & { result: GenerationResult | null };
export type GenerationPage = { items: GenerationOut[]; next_cursor: string | null };
export type GenerationSaved = { materials: AiMaterial[]; flashcards: number };

// Gravação de aula
export type RecordingStatus = "created" | "queued" | "transcribing" | "summarizing" | "ready" | "failed";
export type RetentionDays = 7 | 30 | 90;
export type RecordingIn = {
  subject_id: string;
  title?: string | null;
  consent_recording: true;
  /** Versão do texto atual (`AiConsent.text_version`). */
  consent_version: string;
  retention_days?: RetentionDays;
};
export type RecordingPatch = { title?: string; retention_days?: RetentionDays };
export type RecordingNote = { t_ms: number; text: string };
export type RecordingOut = {
  id: string;
  subject_id: string;
  title: string;
  status: RecordingStatus;
  duration_ms: number | null;
  retention_days: RetentionDays;
  /** Nulo até o envio do áudio. */
  delete_after: string | null;
  error_code: string | null;
  /** Falhou por um motivo que uma nova tentativa pode resolver. */
  retryable: boolean;
  created_at: string;
};
export type LessonItem = { text: string; refs: number[]; needs_review: boolean };
export type LessonCard = { front: string; back: string; refs: number[]; needs_review: boolean };
export type LessonOutput = {
  summary: LessonItem;
  concepts: LessonItem[];
  formulas: LessonItem[];
  examples: LessonItem[];
  important_points: LessonItem[];
  review_questions: LessonItem[];
  flashcards: LessonCard[];
};
export type RecordingOutput = LessonOutput & {
  /** A transcrição passou do limite: o resumo cobre só a parte inicial. */
  truncated: boolean;
  ai_generated: true;
};
export type RecordingDetail = RecordingOut & { notes: RecordingNote[]; output: RecordingOutput | null };
export type RecordingPart =
  | "summary"
  | "concepts"
  | "formulas"
  | "examples"
  | "important_points"
  | "review_questions"
  | "flashcards"
  | "transcript";
export type RecordingSaveIn = { subject_id: string; parts: RecordingPart[] };
export type RecordingPage = { items: RecordingOut[]; next_cursor: string | null };
export type TranscriptSegment = {
  idx: number;
  start_ms: number;
  end_ms: number;
  text: string;
  confidence: number | null;
  /** Pede conferência no áudio. */
  low_confidence: boolean;
};
export type TranscriptPage = { items: TranscriptSegment[]; next_cursor: string | null };
