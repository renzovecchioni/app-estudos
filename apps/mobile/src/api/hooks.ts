import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "./client";
import { tokens } from "./tokens";
import { useSession } from "./session";
import type {
  AttemptOut,
  Enrollment,
  FirstTryRate,
  Mistake,
  Question,
  Solution,
  Subject,
  TokenOut,
  Today,
  Topic,
  TopicStat,
} from "./types";

export const keys = {
  subjects: ["subjects"] as const,
  enrollments: ["enrollments"] as const,
};

function useAuthMutation(path: "/auth/login" | "/auth/register") {
  const { signIn } = useSession();
  return useMutation({
    mutationFn: (body: Record<string, string>) =>
      api<TokenOut>(path, { method: "POST", body }),
    onSuccess: (t) => signIn({ access: t.access_token, refresh: t.refresh_token }),
  });
}

export const useLogin = () => useAuthMutation("/auth/login");
export const useRegister = () => useAuthMutation("/auth/register");

export const useSubjects = () =>
  useQuery({ queryKey: keys.subjects, queryFn: () => api<Subject[]>("/subjects") });

/** Catálogo + matérias próprias; com `q`, filtra por nome ou assunto (sem acento, sem caixa). */
export const useSubjectSearch = (q: string) =>
  useQuery({
    queryKey: [...keys.subjects, "search", q],
    queryFn: () => api<Subject[]>(q ? `/subjects?q=${encodeURIComponent(q)}` : "/subjects"),
    placeholderData: (previous) => previous,
  });

export function useCreateSubject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => api<Subject>("/subjects", { method: "POST", body: { name } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.subjects }),
  });
}

export const useEnrollments = () =>
  useQuery({ queryKey: keys.enrollments, queryFn: () => api<Enrollment[]>("/enrollments") });

export function useSaveEnrollment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: { subjectId: string; exam_date: string | null; daily_minutes: number }) =>
      api<Enrollment>(`/enrollments/${v.subjectId}`, {
        method: "PUT",
        body: { exam_date: v.exam_date, daily_minutes: v.daily_minutes },
      }),
    onSuccess: (saved) => {
      // As abas podem ter guardado a lista vazia; sem isto elas redirecionariam de volta
      // ao onboarding com o cache antigo antes de a revalidação terminar.
      queryClient.setQueryData<Enrollment[]>(keys.enrollments, (old = []) => [
        ...old.filter((e) => e.subject_id !== saved.subject_id),
        saved,
      ]);
      queryClient.invalidateQueries();
    },
  });
}

export const useQuestion = (id: string) =>
  useQuery({
    queryKey: ["question", id],
    queryFn: () => api<Question>(`/questions/${id}`),
    enabled: id !== "",
  });

/** A solução só existe depois da primeira tentativa (a API responde 403 antes). */
export const useSolution = (id: string, enabled: boolean) =>
  useQuery({
    queryKey: ["solution", id],
    queryFn: () => api<Solution>(`/questions/${id}/solution`),
    enabled,
  });

export function useAnswer() {
  const queryClient = useQueryClient();
  return useMutation({
    // Sem botão de dica na v1: hint_used é sempre falso.
    mutationFn: (v: { questionId: string; answer: string; seconds: number }) =>
      api<AttemptOut>("/attempts", {
        method: "POST",
        body: {
          question_id: v.questionId,
          answer: v.answer,
          hint_used: false,
          seconds: v.seconds,
        },
      }),
    onSuccess: () => queryClient.invalidateQueries(),
  });
}

const todayKey = (subjectId?: string) => ["today", subjectId ?? null] as const;
const withSubject = (path: string, subjectId?: string) =>
  subjectId ? `${path}?subject_id=${subjectId}` : path;

export const useToday = (subjectId?: string) =>
  useQuery({
    queryKey: todayKey(subjectId),
    queryFn: () => api<Today>(withSubject("/today", subjectId)),
  });

export function useRedistribute(subjectId?: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<Today>(withSubject("/today/redistribute", subjectId), { method: "POST" }),
    onSuccess: (data) => queryClient.setQueryData(todayKey(subjectId), data),
  });
}

export const useTopics = (subjectId: string) =>
  useQuery({
    queryKey: ["topics", subjectId],
    queryFn: () => api<Topic[]>(`/subjects/${subjectId}/topics`),
  });

export const useTopicStats = () =>
  useQuery({ queryKey: ["stats", "topics"], queryFn: () => api<TopicStat[]>("/stats/topics") });

/** Busca as questões de um assunto na hora do toque (a lista não é exibida). */
export const useTopicQuestions = () =>
  useMutation({
    mutationFn: (topicId: string) => api<Question[]>(`/questions?topic_id=${topicId}`),
  });

export const useMistakes = (onlyUnconfirmed: boolean) =>
  useQuery({
    queryKey: ["mistakes", onlyUnconfirmed],
    queryFn: () =>
      api<Mistake[]>(onlyUnconfirmed ? "/mistakes?only_unconfirmed=true" : "/mistakes"),
  });

/** Confirma o erro (com anotação opcional) e troca o item nas listas em cache pela resposta. */
export function useConfirmMistake() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, note }: { id: string; note: string | null }) =>
      api<Mistake>(`/mistakes/${id}/confirm`, { method: "POST", body: { note } }),
    onSuccess: (updated) =>
      queryClient.setQueriesData<Mistake[]>({ queryKey: ["mistakes"] }, (list) =>
        list?.map((m) => (m.id === updated.id ? updated : m)),
      ),
  });
}

export const useFirstTryRate = () =>
  useQuery({
    queryKey: ["stats", "first-try-rate"],
    queryFn: () => api<FirstTryRate>("/stats/first-try-rate"),
  });

/** Encerra a sessão no servidor (se der) e sempre limpa os tokens do aparelho. */
export function useLogout() {
  const { signOut } = useSession();
  return useMutation({
    mutationFn: async () => {
      const t = await tokens.get();
      if (t) {
        try {
          await api("/auth/logout", { method: "POST", body: { refresh_token: t.refresh } });
        } catch {
          // sem rede: a sessão local é encerrada mesmo assim
        }
      }
      await signOut();
    },
  });
}
