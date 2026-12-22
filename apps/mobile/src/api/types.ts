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

export type MaterialKind = "note" | "link" | "pdf" | "image";

export type Material = {
  id: string;
  subject_id: string;
  kind: MaterialKind;
  title: string;
  body: string | null;
  url: string | null;
  file_id: string | null;
  created_at: string;
};

export type Flashcard = {
  id: string;
  subject_id: string;
  front: string;
  back: string;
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
  is_restricted_minor: boolean;
};

export type ProfilePatch = Partial<
  Pick<Me, "username" | "display_name" | "bio" | "birth_date" | "timezone">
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
