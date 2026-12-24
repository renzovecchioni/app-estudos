import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { remindersSupported, syncReminder } from "@/lib/reminders";

import { api } from "./client";
import type {
  DayOut,
  Exam,
  ExamScope,
  GlobalOverview,
  Me,
  OverviewPeriod,
  ProfilePatch,
  Settings,
  SettingsPatch,
  Streak,
} from "./types";

export const productivityKeys = {
  me: ["me"] as const,
  exams: ["exams"] as const,
  settings: ["settings"] as const,
  streak: ["activity", "streak"] as const,
  calendar: (month: string) => ["activity", "calendar", month] as const,
};

export const useMe = () =>
  useQuery({ queryKey: productivityKeys.me, queryFn: () => api<Me>("/me") });

/** Só os campos enviados mudam; `null` limpa. Ao salvar, o perfil em cache é substituído. */
export function useUpdateProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: ProfilePatch) => api<Me>("/me", { method: "PATCH", body: patch }),
    onSuccess: (me, patch) => {
      queryClient.setQueryData(productivityKeys.me, me);
      // Nome, bio, interesses e visibilidade aparecem no perfil público (o meu e o dos outros).
      queryClient.invalidateQueries({ queryKey: ["social", "profile"] });
      // O fuso define o dia local: Hoje, meta, sequência e estatísticas precisam ser refeitos.
      if (patch.timezone !== undefined) {
        for (const key of ["today", "activity", "learn"]) queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
  });
}

/** Define a foto de perfil (`fileId` de um arquivo seu) ou a remove (`null`). Devolve o `Me` novo. */
export function useSetAvatar() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fileId: string | null) =>
      api<Me>("/me/avatar", { method: "PUT", body: { file_id: fileId } }),
    onSuccess: (me) => {
      queryClient.setQueryData(productivityKeys.me, me);
      queryClient.invalidateQueries({ queryKey: ["social", "profile"] });
    },
  });
}

export const useExams = (scope: ExamScope) =>
  useQuery({
    queryKey: [...productivityKeys.exams, scope],
    queryFn: () => api<Exam[]>(`/exams?scope=${scope}`),
  });

/** Mudar uma prova muda a contagem do Hoje e a data nos cartões das matérias. */
function useExamMutation<V>(fn: (v: V) => Promise<unknown>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () =>
      Promise.all(
        [productivityKeys.exams, ["today"], ["learn"]].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      ),
  });
}

export type ExamInput = { subject_id: string; title: string; exam_date: string };

export const useCreateExam = () =>
  useExamMutation((body: ExamInput) => api<Exam>("/exams", { method: "POST", body }));

export const useUpdateExam = () =>
  useExamMutation((v: { id: string; title?: string; exam_date?: string }) =>
    api<Exam>(`/exams/${v.id}`, { method: "PATCH", body: { title: v.title, exam_date: v.exam_date } }),
  );

export const useDeleteExam = () =>
  useExamMutation((id: string) => api<void>(`/exams/${id}`, { method: "DELETE" }));

export const useSettings = () =>
  useQuery({ queryKey: productivityKeys.settings, queryFn: () => api<Settings>("/settings") });

/** `enabled=false` não faz a chamada (a sequência desligada não consulta a API). */
export const useStreak = (enabled = true) =>
  useQuery({
    queryKey: productivityKeys.streak,
    queryFn: () => api<Streak>("/activity/streak"),
    enabled,
  });

/** `month` no formato YYYY-MM. */
export const useCalendar = (month: string, enabled = true) =>
  useQuery({
    queryKey: productivityKeys.calendar(month),
    queryFn: () => api<DayOut[]>(`/activity/calendar?month=${month}`),
    enabled,
    placeholderData: (previous) => previous,
  });

/** Todas as matérias matriculadas, no período escolhido. */
export const useGlobalOverview = (period: OverviewPeriod, enabled = true) =>
  useQuery({
    queryKey: ["learn", "overview", "global", period],
    queryFn: () => api<GlobalOverview>(`/learn/overview?period=${period}`),
    placeholderData: (previous) => previous,
    enabled,
  });

/** A meta muda o cartão do dia, o calendário e o cumprimento das metas: tudo isso é recarregado. */
export function useUpdateSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: SettingsPatch) =>
      api<Settings>("/settings", { method: "PATCH", body: patch }),
    onSuccess: (saved) => {
      queryClient.setQueryData(productivityKeys.settings, saved);
      queryClient.invalidateQueries({ queryKey: ["activity"] });
      queryClient.invalidateQueries({ queryKey: ["learn", "overview", "global"] });
    },
  });
}

/** Reagenda o lembrete com o que o servidor guarda (cobre reinstalar e trocar de aparelho). */
export function useReminderSync(): void {
  const settings = useSettings();
  const data = settings.data;
  useEffect(() => {
    if (!remindersSupported || !data) return;
    syncReminder(data.reminders_enabled, data.reminder_time, data.daily_goal_minutes).catch(() => {
      // Sem permissão ou sem suporte: o lembrete só não toca; a tela de configurações explica.
    });
  }, [data?.reminders_enabled, data?.reminder_time, data?.daily_goal_minutes]); // eslint-disable-line react-hooks/exhaustive-deps
}
