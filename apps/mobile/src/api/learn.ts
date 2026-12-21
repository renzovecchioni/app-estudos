import { useQuery } from "@tanstack/react-query";

import { api } from "./client";
import type { OverviewPeriod, SubjectCard, SubjectOverview } from "./types";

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
