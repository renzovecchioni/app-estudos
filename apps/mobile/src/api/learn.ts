import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { loadActive } from "@/lib/activeSession";
import { flushPending } from "@/lib/pendingSessions";

import { api } from "./client";
import type {
  AttemptItem,
  Topic,
  OverviewPeriod,
  QuestionScope,
  ScopedQuestion,
  SubjectCard,
  SubjectOverview,
} from "./types";

export const learnKeys = {
  cards: ["learn", "subjects"] as const,
  overview: (subjectId: string, period: OverviewPeriod) =>
    ["learn", "overview", subjectId, period] as const,
};

export const useSubjectCards = () =>
  useQuery({ queryKey: learnKeys.cards, queryFn: () => api<SubjectCard[]>("/learn/subjects") });

export const useOverview = (subjectId: string, period: OverviewPeriod) =>
  useQuery({
    queryKey: learnKeys.overview(subjectId, period),
    queryFn: () =>
      api<SubjectOverview>(`/learn/subjects/${subjectId}/overview?period=${period}`),
    // Ao trocar de período mantém o anterior na tela até o novo chegar.
    placeholderData: (previous) => previous,
  });

export type StudySessionBody = {
  client_id: string;
  subject_id: string;
  started_at: string;
  ended_at: string;
  studied_seconds: number;
  method: "free" | "pomodoro" | "custom";
  goal?: string;
  /** Só no método personalizado. */
  planned_seconds?: number;
  interruptions: number;
};

export const activeSessionKey = ["activeSession"] as const;

/** Sessão de estudo que ficou aberta (app fechado ou tela abandonada), ou `null`. */
export const useActiveSession = () =>
  useQuery({ queryKey: activeSessionKey, queryFn: loadActive, staleTime: 0 });

/** Envia as sessões guardadas por falta de rede; devolve uma função segura para chamar a qualquer hora. */
export function useFlushPendingSessions() {
  const queryClient = useQueryClient();
  return useCallback(async () => {
    let sent = false;
    await flushPending(async (body) => {
      await api<unknown>("/study-sessions", { method: "POST", body });
      sent = true;
    });
    if (sent) {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["learn"] }),
        queryClient.invalidateQueries({ queryKey: ["activity"] }),
      ]);
    }
  }, [queryClient]);
}

/** Reenviar o mesmo `client_id` não duplica as horas (o servidor ignora o repetido). */
export function useSaveStudySession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: StudySessionBody) =>
      api<unknown>("/study-sessions", { method: "POST", body }),
    // Estudar muda também a meta do dia, a sequência e o calendário.
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["learn"] }),
        queryClient.invalidateQueries({ queryKey: ["activity"] }),
      ]),
  });
}

const QUESTIONS_PAGE = 20;

export const useScopedQuestions = (subjectId: string, scope: QuestionScope, topicId?: string) =>
  useInfiniteQuery({
    queryKey: ["learn", "questions", subjectId, scope, topicId ?? null],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      api<ScopedQuestion[]>(
        `/learn/subjects/${subjectId}/questions?scope=${scope}${topicId ? `&topic_id=${topicId}` : ""}&limit=${QUESTIONS_PAGE}&offset=${pageParam}`,
      ),
    getNextPageParam: (last, all) =>
      last.length === QUESTIONS_PAGE ? all.length * QUESTIONS_PAGE : undefined,
  });

/** Salva ou remove dos salvos conforme o estado atual e atualiza as listas da aba. */
export function useToggleSaved() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: { questionId: string; saved: boolean }) =>
      api<void>(`/questions/${v.questionId}/saved`, { method: v.saved ? "DELETE" : "PUT" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["learn", "questions"] }),
  });
}

const HISTORY_PAGE = 20;

export const useAttemptHistory = (subjectId: string) =>
  useInfiniteQuery({
    queryKey: ["learn", "attempts", subjectId],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      api<AttemptItem[]>(
        `/learn/subjects/${subjectId}/attempts?limit=${HISTORY_PAGE}&offset=${pageParam}`,
      ),
    getNextPageParam: (last, all) => (last.length === HISTORY_PAGE ? all.length * HISTORY_PAGE : undefined),
  });

/** Invalida o que depende da estrutura da matéria (assuntos, contagens, overview, questões). */
function invalidateSubjectContent(queryClient: ReturnType<typeof useQueryClient>, subjectId: string) {
  queryClient.invalidateQueries({ queryKey: ["topics", subjectId] });
  queryClient.invalidateQueries({ queryKey: ["learn"] });
}

export function useCreateTopic(subjectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (name: string) =>
      api<Topic>(`/subjects/${subjectId}/topics`, { method: "POST", body: { name } }),
    onSuccess: () => invalidateSubjectContent(queryClient, subjectId),
  });
}

export type OwnQuestionBody = {
  topic_id: string;
  statement: string;
  choices: string[];
  correct_answer: string;
  short_solution: string;
  step_solution?: string | null;
};

export function useCreateQuestion(subjectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: OwnQuestionBody) => api<unknown>("/questions", { method: "POST", body }),
    onSuccess: () => invalidateSubjectContent(queryClient, subjectId),
  });
}
